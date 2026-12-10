import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("firebase-functions/v2/scheduler", () => ({
  onSchedule: (_opts: unknown, handler: unknown) => handler,
}));
vi.mock("../firebase", () => ({ getDb: vi.fn() }));

import { logger } from "firebase-functions/v2";
import { getDb } from "../firebase";
import { Timestamp, createFakeFirestore } from "../testing/fake-firestore";
import { releaseMissedCheckIns, roomsMinuteTick } from "./rooms-minute-tick";

const MINUTE = 60_000;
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

describe("roomsMinuteTick", () => {
  it("runs against the default Firestore and clock", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    seedBooking("offices/o1/bookings/late");
    await (roomsMinuteTick as unknown as () => Promise<void>)();
    expect(db.read("offices/o1/bookings/late")).toMatchObject({ status: "released" });
    vi.useRealTimers();
  });
});
