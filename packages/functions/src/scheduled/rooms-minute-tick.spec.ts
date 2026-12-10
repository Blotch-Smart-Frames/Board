import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("firebase-functions/v2/scheduler", () => ({
  onSchedule: (_opts: unknown, handler: unknown) => handler,
}));
vi.mock("../firebase", () => ({ getDb: vi.fn() }));
const enqueueTask = vi.hoisted(() => vi.fn());
vi.mock("firebase-admin/functions", () => ({
  getFunctions: () => ({ taskQueue: () => ({ enqueue: enqueueTask }) }),
}));

import { logger } from "firebase-functions/v2";
import { getDb } from "../firebase";
import { Timestamp, createFakeFirestore } from "../testing/fake-firestore";
import {
  TICK_MS,
  pingMeetingBoundaries,
  releaseMissedCheckIns,
  roomsMinuteTick,
} from "./rooms-minute-tick";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.UTC(2026, 9, 13, 9, 0, 0);

let db: ReturnType<typeof createFakeFirestore>;

function seedBooking(path: string, fields: Record<string, unknown> = {}) {
  db.seed(path, {
    roomId: "r1",
    status: "confirmed",
    start: Timestamp.fromMillis(NOW - 15 * MINUTE),
    end: Timestamp.fromMillis(NOW + 45 * MINUTE),
    checkInDeadline: Timestamp.fromMillis(NOW - 5 * MINUTE),
    checkedInAt: null,
    ...fields,
  });
}

beforeEach(() => {
  vi.mocked(logger.info).mockClear();
  vi.mocked(logger.error).mockClear();
  enqueueTask.mockReset().mockResolvedValue(undefined);
  db = createFakeFirestore();
  vi.mocked(getDb).mockReturnValue(db.asFirestore());
  db.seed("offices/o1/rooms/r1", { name: "Boardroom", bookingSeq: 3 });
  db.seed("offices/o2/rooms/r1", { name: "Huddle" });
});

const deps = () => ({ db: db.asFirestore(), now: () => NOW });

describe("releaseMissedCheckIns", () => {
  it("releases bookings past their deadline across offices", async () => {
    seedBooking("offices/o1/bookings/late");
    seedBooking("offices/o2/bookings/late-too", { checkInDeadline: Timestamp.fromMillis(NOW) });

    await expect(releaseMissedCheckIns(deps())).resolves.toBe(2);

    expect(db.read("offices/o1/bookings/late")).toMatchObject({ status: "released" });
    expect((db.read("offices/o1/bookings/late")?.["endedAt"] as Timestamp).toMillis()).toBe(NOW);
    expect(db.read("offices/o2/bookings/late-too")).toMatchObject({ status: "released" });
    expect(db.read("offices/o1/rooms/r1")?.["bookingSeq"]).toBe(4);
    expect(db.read("offices/o2/rooms/r1")?.["bookingSeq"]).toBe(1);
    expect(logger.info).toHaveBeenCalledWith("Released rooms nobody checked in to", { released: 2 });
  });

  it("leaves checked-in, future-deadline, finished and no-check-in bookings alone", async () => {
    seedBooking("offices/o1/bookings/checked-in", { checkInDeadline: null, checkedInAt: Timestamp.fromMillis(NOW - MINUTE) });
    seedBooking("offices/o1/bookings/not-yet", { checkInDeadline: Timestamp.fromMillis(NOW + MINUTE) });
    seedBooking("offices/o1/bookings/cancelled", { status: "cancelled" });

    await expect(releaseMissedCheckIns(deps())).resolves.toBe(0);
    expect(db.read("offices/o1/bookings/not-yet")).toMatchObject({ status: "confirmed" });
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("skips a booking checked in between the query and the transaction", async () => {
    seedBooking("offices/o1/bookings/late");
    const runTransaction = db.runTransaction.bind(db);
    vi.spyOn(db, "runTransaction").mockImplementationOnce(async (fn) => {
      db.seed("offices/o1/bookings/late", { roomId: "r1", status: "confirmed", checkInDeadline: null });
      return runTransaction(fn);
    });
    await expect(releaseMissedCheckIns(deps())).resolves.toBe(0);
  });

  it("skips a booking deleted, or moved later, before the transaction", async () => {
    seedBooking("offices/o1/bookings/gone");
    seedBooking("offices/o1/bookings/moved");
    const runTransaction = db.runTransaction.bind(db);
    vi.spyOn(db, "runTransaction")
      .mockImplementationOnce(async (fn) => {
        await db.doc("offices/o1/bookings/gone").delete();
        return runTransaction(fn);
      })
      .mockImplementationOnce(async (fn) => {
        seedBooking("offices/o1/bookings/moved", { checkInDeadline: Timestamp.fromMillis(NOW + MINUTE) });
        return runTransaction(fn);
      });
    await expect(releaseMissedCheckIns(deps())).resolves.toBe(0);
  });

  it("releases a booking whose room was deleted without touching the room", async () => {
    seedBooking("offices/o1/bookings/orphan", { roomId: "gone" });
    await expect(releaseMissedCheckIns(deps())).resolves.toBe(1);
    expect(db.read("offices/o1/rooms/gone")).toBeUndefined();
  });

  it("logs a failure and carries on with the rest", async () => {
    seedBooking("offices/o1/bookings/a");
    seedBooking("offices/o1/bookings/b");
    const failure = new Error("contention");
    const runTransaction = db.runTransaction.bind(db);
    vi.spyOn(db, "runTransaction")
      .mockRejectedValueOnce(failure)
      .mockImplementationOnce((fn) => runTransaction(fn));
    await expect(releaseMissedCheckIns(deps())).resolves.toBe(1);
    expect(logger.error).toHaveBeenCalledWith("Couldn't release a booking", {
      path: "offices/o1/bookings/a",
      error: failure,
    });
  });
});

describe("pingMeetingBoundaries", () => {
  const at = (ms: number) => Timestamp.fromMillis(NOW + ms);
  const boundaryDeps = (enqueue = vi.fn().mockResolvedValue(undefined)) => ({ ...deps(), enqueue });

  it("pings each room where a meeting started or ended in the last tick, once", async () => {
    // Started this tick, and another ended this tick in the same room.
    seedBooking("offices/o1/bookings/started", { start: at(-1000), end: at(30 * MINUTE) });
    seedBooking("offices/o1/bookings/ended", { start: at(-HOUR), end: at(0) });
    seedBooking("offices/o2/bookings/ended", { start: at(-HOUR), end: at(-TICK_MS + 1) });
    // Outside the tick, or not confirmed.
    seedBooking("offices/o1/bookings/earlier", { roomId: "r2", start: at(-TICK_MS), end: at(HOUR) });
    seedBooking("offices/o1/bookings/later", { roomId: "r3", start: at(1), end: at(HOUR) });
    seedBooking("offices/o1/bookings/cancelled", { roomId: "r4", status: "cancelled", start: at(-1) });
    const enqueue = vi.fn().mockResolvedValue(undefined);

    await expect(pingMeetingBoundaries(boundaryDeps(enqueue))).resolves.toBe(2);

    expect(enqueue.mock.calls).toEqual([
      [{ officeId: "o1", roomId: "r1" }, NOW],
      [{ officeId: "o2", roomId: "r1" }, NOW],
    ]);
  });

  it("covers the minute it was scheduled for, however late it runs", async () => {
    seedBooking("offices/o1/bookings/started", { start: at(-30_000) });
    const late = { ...boundaryDeps(), now: () => NOW + 90_000 };

    // Run 90 seconds late, the meeting that started 30 seconds before the scheduled
    // minute is still in this tick, and the next tick starts where this one ends.
    await expect(pingMeetingBoundaries(late, NOW)).resolves.toBe(1);
    await expect(pingMeetingBoundaries(late, NOW + TICK_MS)).resolves.toBe(0);
  });

  it("logs a ping it couldn't queue, and carries on", async () => {
    seedBooking("offices/o1/bookings/started", { start: at(-1000) });
    seedBooking("offices/o2/bookings/started", { start: at(-1000) });
    const enqueue = vi.fn().mockRejectedValueOnce(new Error("quota")).mockResolvedValue(undefined);

    await expect(pingMeetingBoundaries(boundaryDeps(enqueue))).resolves.toBe(2);

    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(
      "Couldn't queue a display ping",
      expect.objectContaining({ officeId: "o1", roomId: "r1" }),
    );
  });
});

describe("roomsMinuteTick", () => {
  it("releases, then pings, against the default Firestore, clock and task queue", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    seedBooking("offices/o1/bookings/late");
    seedBooking("offices/o2/bookings/started", { start: Timestamp.fromMillis(NOW - 1000), checkInDeadline: null });
    const run = roomsMinuteTick as unknown as (event: { scheduleTime: string }) => Promise<void>;
    await run({ scheduleTime: new Date(NOW).toISOString() });
    expect(db.read("offices/o1/bookings/late")).toMatchObject({ status: "released" });
    expect(enqueueTask).toHaveBeenCalledWith({ officeId: "o2", roomId: "r1" }, expect.anything());
    vi.useRealTimers();
  });

  it("still pings this minute's meeting starts and ends when releasing fails", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW + 20_000);
    seedBooking("offices/o2/bookings/started", { start: Timestamp.fromMillis(NOW - 1000), checkInDeadline: null });
    const failure = new Error("unavailable");
    const collectionGroup = db.asFirestore().collectionGroup.bind(db.asFirestore());
    vi.spyOn(db.asFirestore(), "collectionGroup")
      .mockImplementationOnce(() => {
        throw failure;
      })
      .mockImplementation(collectionGroup);

    const run = roomsMinuteTick as unknown as (event: { scheduleTime: string }) => Promise<void>;
    await run({ scheduleTime: new Date(NOW).toISOString() });

    expect(logger.error).toHaveBeenCalledWith("Couldn't release missed check-ins", { error: failure });
    expect(enqueueTask).toHaveBeenCalledWith({ officeId: "o2", roomId: "r1" }, expect.anything());
    vi.useRealTimers();
  });
});
