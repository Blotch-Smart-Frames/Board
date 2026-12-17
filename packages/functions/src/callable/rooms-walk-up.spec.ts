import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("firebase-functions/params", () => ({
  defineSecret: () => ({ value: () => "door-secret" }),
}));
vi.mock("firebase-functions/v2/https", () => {
  class HttpsError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  }
  return { HttpsError, onCall: (_opts: unknown, handler: unknown) => handler };
});
vi.mock("../firebase", () => ({ getDb: vi.fn() }));

import type { WalkUpStatus } from "@blotch/model";
import { getDb } from "../firebase";
import { doorToken } from "../rooms/door-token";
import { Timestamp, createFakeFirestore } from "../testing/fake-firestore";
import { ORG_ID, seedOrganization } from "../testing/org-fixtures";
import { ADDRESS_LIMIT, DOOR_CHANGE_LIMIT, roomsWalkUp, runRoomsWalkUp } from "./rooms-walk-up";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** 10:00 in London. */
const NOW = Date.UTC(2026, 9, 13, 9, 0);
const OFFICE = "offices/o1";
const ROOM = `${OFFICE}/rooms/r1`;

type Callable = (request: CallableRequest<unknown>) => Promise<Record<string, unknown>>;
const call = roomsWalkUp as unknown as Callable;

let db: ReturnType<typeof createFakeFirestore>;
let ip = "203.0.113.1";

const token = (version = 0, kind: "daily" | "printed" = "daily", at = NOW) =>
  doorToken({ secret: "door-secret", officeId: "o1", roomId: "r1", version }, kind, at);

function request(data: Record<string, unknown>, uid?: string, name?: string) {
  return {
    auth: uid ? { uid, token: { name, email: `${uid}@example.com` } } : undefined,
    rawRequest: { ip },
    data: { officeId: "o1", roomId: "r1", token: token(), ...data },
  } as unknown as CallableRequest<unknown>;
}

function seedRoom(walkUp: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  db.seed(ROOM, {
    name: "Boardroom",
    capacity: 8,
    floor: "2nd floor",
    privacy: "organizer",
    checkIn: { required: true, releaseAfterMinutes: 10, opensMinutesBefore: 5 },
    walkUp: { enabled: true, anonymous: true, maxMinutes: 60, ...walkUp },
    ...extra,
  });
}

function seedBooking(id: string, startMinutes: number, endMinutes: number, fields: Record<string, unknown> = {}) {
  db.seed(`${OFFICE}/bookings/${id}`, {
    roomId: "r1",
    title: "Secret plans",
    organizer: { uid: "alice", name: "Alice", email: "alice@example.com" },
    start: Timestamp.fromMillis(NOW + startMinutes * MINUTE),
    end: Timestamp.fromMillis(NOW + endMinutes * MINUTE),
    status: "confirmed",
    source: "board",
    checkInDeadline: null,
    checkedInAt: null,
    endedAt: null,
    ...fields,
  });
}

const booking = (id: string) => db.read(`${OFFICE}/bookings/${id}`) as Record<string, unknown>;
const millis = (value: unknown) => (value as Timestamp).toMillis();
const status = async (uid?: string) => (await call(request({ action: "status" }, uid))) as unknown as WalkUpStatus;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  ip = `203.0.113.${Math.floor(Math.random() * 250)}`;
  db = createFakeFirestore();
  vi.mocked(getDb).mockReturnValue(db.asFirestore());
  seedOrganization(db, { owner: "owner", member: "member", viewer: "r-viewers" }, { roles: { "r-viewers": [] } });
  db.seed(OFFICE, { name: "HQ", orgId: ORG_ID, timeZone: "Europe/London" });
  seedRoom();
});

describe("roomsWalkUp", () => {
  describe("door links", () => {
    it("refuses bad requests, missing rooms and expired or rotated tokens", async () => {
      await expect(call(request({ action: "nope" }))).rejects.toMatchObject({ code: "invalid-argument" });
      await expect(call(request({ action: "status", roomId: "gone" }))).rejects.toMatchObject({ code: "not-found" });
      await expect(
        call(request({ action: "status", token: token(0, "daily", NOW - 2 * DAY) })),
      ).rejects.toMatchObject({ code: "permission-denied", message: "This link has expired. Scan the code at the room again." });
      seedRoom({}, { doorTokenVersion: 1 });
      await expect(call(request({ action: "status" }))).rejects.toMatchObject({ code: "permission-denied" });
      await expect(call(request({ action: "status", token: token(1, "printed") }))).resolves.toBeDefined();
    });

    it("rethrows unexpected errors untouched", async () => {
      const failure = new Error("Firestore is down");
      const real = db.runTransaction.bind(db);
      let calls = 0;
      // The first two transactions are the rate limits; the third is the booking.
      vi.spyOn(db, "runTransaction").mockImplementation((fn) => {
        calls += 1;
        return calls === 3 ? Promise.reject(failure) : real(fn);
      });
      await expect(call(request({ action: "book", minutes: 15 }))).rejects.toBe(failure);
    });
  });

  describe("status", () => {
    it("shows the room and what's left today, as the room's privacy allows", async () => {
      seedBooking("earlier", -120, -60);
      seedBooking("cancelled", 30, 60, { status: "cancelled" });
      seedBooking("later", 45, 90, { source: "walk-up" });

      const result = await status();

      expect(result).toMatchObject({
        room: { name: "Boardroom", capacity: 8, floor: "2nd floor", timeZone: "Europe/London", checkInRequired: true },
        now: NOW,
        status: "free",
        until: NOW + 45 * MINUTE,
        current: null,
        checkIn: null,
        bookOptions: [15, 30, 45],
        signInToBook: false,
      });
      expect(result.bookings).toEqual([
        expect.objectContaining({ id: "later", title: null, organizer: "Alice", walkUp: true }),
      ]);
      expect(JSON.stringify(result)).not.toContain("alice@example.com");
    });

    it("offers no booking while the room is in use, and points at the meeting on now", async () => {
      seedBooking("now", -10, 20);
      const result = await status();
      expect(result).toMatchObject({ status: "busy", current: 0, bookOptions: [] });
    });

    it("points at the meeting someone can check in to, from just before it starts", async () => {
      const deadline = (minutes: number) => ({ checkInDeadline: Timestamp.fromMillis(NOW + minutes * MINUTE) });
      seedBooking("soon", 6, 30, deadline(16));
      expect((await status()).checkIn).toBeNull();

      seedBooking("soon", 5, 30, deadline(15));
      expect(await status()).toMatchObject({ status: "free", checkIn: 0 });

      seedBooking("soon", -5, 30, deadline(5));
      expect(await status()).toMatchObject({ status: "check-in", current: 0, checkIn: 0 });

      seedBooking("soon", -5, 30, { ...deadline(5), checkedInAt: Timestamp.fromMillis(NOW) });
      expect((await status()).checkIn).toBeNull();
      seedBooking("soon", -15, 30, deadline(-5));
      expect((await status()).checkIn).toBeNull();
      seedBooking("soon", 0, 30);
      expect((await status()).checkIn).toBeNull();
    });

    it("keeps booking lengths within the room's limit", async () => {
      seedRoom({ maxMinutes: 30 });
      expect((await status()).bookOptions).toEqual([15, 30]);
    });

    it("asks people to sign in when only people in the organization who book rooms may", async () => {
      seedRoom({ anonymous: false });
      expect(await status()).toMatchObject({ bookOptions: [], signInToBook: true });
      expect(await status("stranger")).toMatchObject({ bookOptions: [], signInToBook: true });
      // In the organization, but in a role that can't book rooms.
      expect(await status("viewer")).toMatchObject({ bookOptions: [], signInToBook: true });
      expect(await status("member")).toMatchObject({ bookOptions: [15, 30, 45, 60], signInToBook: false });
    });

    it("offers nothing when booking at the door is off", async () => {
      seedRoom({ enabled: false });
      expect(await status()).toMatchObject({ bookOptions: [], signInToBook: false });
    });
  });

  describe("book", () => {
    it("books from now, checked in, for someone who hasn't signed in", async () => {
      const { bookingId } = await call(request({ action: "book", minutes: 30, name: `  ${"Visitor".padEnd(50, "!")}  ` }));
      expect(booking(bookingId as string)).toMatchObject({
        roomId: "r1",
        title: "",
        organizer: { uid: null, name: "Visitor".padEnd(40, "!"), email: null },
        status: "confirmed",
        source: "walk-up",
        checkInDeadline: null,
        createdBy: "door",
      });
      expect(millis(booking(bookingId as string)["start"])).toBe(NOW);
      expect(millis(booking(bookingId as string)["end"])).toBe(NOW + 30 * MINUTE);
      expect(millis(booking(bookingId as string)["checkedInAt"])).toBe(NOW);
      expect(db.read(ROOM)?.["bookingSeq"]).toBe(1);
    });

    it("names an anonymous booking when no name is given", async () => {
      const { bookingId } = await call(request({ action: "book", minutes: 15, name: "   " }));
      expect(booking(bookingId as string)["organizer"]).toMatchObject({ name: "Walk-up booking" });
    });

    it("books for a signed-in member under their own name", async () => {
      seedRoom({ anonymous: false });
      const { bookingId } = await call(request({ action: "book", minutes: 15 }, "member", "Mia"));
      expect(booking(bookingId as string)).toMatchObject({
        organizer: { uid: "member", name: "Mia", email: "member@example.com" },
        createdBy: "member",
      });
      const { bookingId: unnamed } = await runRoomsWalkUp(request({ action: "book", minutes: 15, officeId: "o1" }, "owner"), {
        db: db.asFirestore(),
        secret: "door-secret",
        now: () => NOW + 15 * MINUTE,
      }) as { bookingId: string };
      expect(booking(unnamed)["organizer"]).toMatchObject({ name: "owner@example.com" });
    });

    it("names a member with neither a name nor an email on their account", async () => {
      const bare = {
        ...request({ action: "book", minutes: 15 }),
        auth: { uid: "member", token: {} },
      } as unknown as CallableRequest<unknown>;
      const { bookingId } = await call(bare);
      expect(booking(bookingId as string)["organizer"]).toEqual({ uid: "member", name: "Board user", email: null });
    });

    it("refuses when booking at the door is off, or needs a member", async () => {
      seedRoom({ enabled: false });
      await expect(call(request({ action: "book", minutes: 15 }))).rejects.toMatchObject({
        code: "failed-precondition",
        message: "Booking at the door is turned off for this room.",
      });
      seedRoom({ anonymous: false });
      await expect(call(request({ action: "book", minutes: 15 }, "stranger"))).rejects.toMatchObject({
        code: "permission-denied",
      });
    });

    it("refuses lengths that aren't offered", async () => {
      seedRoom({ maxMinutes: 30 });
      for (const minutes of [10, 45]) {
        await expect(call(request({ action: "book", minutes }))).rejects.toMatchObject({
          code: "invalid-argument",
          message: "Book this room for up to 30 minutes at the door.",
        });
      }
    });

    it("refuses to clash with the next meeting", async () => {
      seedBooking("soon", 20, 60);
      await expect(call(request({ action: "book", minutes: 30 }))).rejects.toMatchObject({
        code: "failed-precondition",
        message: "The room is already booked for part of that time.",
      });
    });
  });

  describe("check in", () => {
    it("checks in to a meeting whose check-in is open", async () => {
      seedBooking("b1", 3, 60, { checkInDeadline: Timestamp.fromMillis(NOW + 13 * MINUTE) });
      await call(request({ action: "checkIn", bookingId: "b1" }));
      expect(booking("b1")).toMatchObject({ checkInDeadline: null });
      expect(millis(booking("b1")["checkedInAt"])).toBe(NOW);
    });

    it("refuses other rooms' bookings, finished ones, and the wrong time", async () => {
      seedBooking("other", 0, 60, { roomId: "r2" });
      await expect(call(request({ action: "checkIn", bookingId: "other" }))).rejects.toMatchObject({ code: "not-found" });
      seedBooking("released", 0, 60, { status: "released" });
      await expect(call(request({ action: "checkIn", bookingId: "released" }))).rejects.toMatchObject({
        message: "This booking was already released.",
      });
      seedBooking("done", 0, 60, { checkedInAt: Timestamp.fromMillis(NOW) });
      await expect(call(request({ action: "checkIn", bookingId: "done" }))).rejects.toMatchObject({
        message: "Someone has already checked in.",
      });
      seedBooking("early", 6, 60);
      await expect(call(request({ action: "checkIn", bookingId: "early" }))).rejects.toMatchObject({
        message: "Check-in hasn't opened yet.",
      });
      seedBooking("over", -60, 0);
      await expect(call(request({ action: "checkIn", bookingId: "over" }))).rejects.toMatchObject({
        message: "This meeting is already over.",
      });
      seedBooking("late", -20, 40, { checkInDeadline: Timestamp.fromMillis(NOW) });
      await expect(call(request({ action: "checkIn", bookingId: "late" }))).rejects.toMatchObject({
        message: "Too late to check in: the room is being given back.",
      });
    });
  });

  describe("extend and end", () => {
    it("extends a walk-up meeting on now by 15 minutes, within the room's limit", async () => {
      seedBooking("b1", -10, 20, { source: "walk-up" });
      await call(request({ action: "extend", bookingId: "b1" }));
      expect(millis(booking("b1")["end"])).toBe(NOW + 35 * MINUTE);

      seedBooking("b1", -10, 50, { source: "walk-up" });
      await expect(call(request({ action: "extend", bookingId: "b1" }))).rejects.toMatchObject({
        message: "At the door, a booking can run at most 60 minutes from now.",
      });
    });

    it("won't extend a walk-up meeting past the longest a booking can be", async () => {
      seedBooking("b1", -(12 * 60 - 10), 5, { source: "walk-up" });
      await expect(call(request({ action: "extend", bookingId: "b1" }))).rejects.toMatchObject({
        code: "invalid-argument",
        message: "A booking can be at most 12 hours long.",
      });
      expect(millis(booking("b1")["end"])).toBe(NOW + 5 * MINUTE);
    });

    it("won't extend into the next meeting", async () => {
      seedBooking("b1", -10, 20, { source: "walk-up" });
      seedBooking("next", 25, 60);
      await expect(call(request({ action: "extend", bookingId: "b1" }))).rejects.toMatchObject({
        message: "The room is already booked for part of that time.",
      });
    });

    it("ends a walk-up meeting on now", async () => {
      seedBooking("b1", -10, 20, { source: "walk-up" });
      await call(request({ action: "end", bookingId: "b1" }));
      expect(booking("b1")).toMatchObject({ status: "ended" });
      expect(millis(booking("b1")["end"])).toBe(NOW);
    });

    it("only changes walk-up meetings that are on now", async () => {
      seedBooking("board", -10, 20);
      await expect(call(request({ action: "end", bookingId: "board" }))).rejects.toMatchObject({
        code: "permission-denied",
        message: "This meeting was booked in Board. Its organizer can change it there.",
      });
      seedBooking("later", 30, 60, { source: "walk-up" });
      await expect(call(request({ action: "extend", bookingId: "later" }))).rejects.toMatchObject({
        message: "Only the meeting on now can be changed here.",
      });
      seedBooking("over", -30, 0, { source: "walk-up" });
      await expect(call(request({ action: "end", bookingId: "over" }))).rejects.toMatchObject({
        message: "Only the meeting on now can be changed here.",
      });
    });
  });

  describe("rate limits", () => {
    it("limits changes at one door", async () => {
      seedBooking("b1", 30, 60);
      for (let i = 0; i < DOOR_CHANGE_LIMIT.limit; i += 1) {
        ip = `198.51.100.${i}`;
        await call(request({ action: "checkIn", bookingId: "b1" })).catch(() => undefined);
      }
      await expect(call(request({ action: "checkIn", bookingId: "b1" }))).rejects.toMatchObject({
        code: "resource-exhausted",
      });
      // Viewing the room still works.
      await expect(status()).resolves.toBeDefined();
    });

    it("doesn't spend a door's changes on links with a bad token", async () => {
      seedBooking("b1", -10, 20, { source: "walk-up" });
      for (let i = 0; i < DOOR_CHANGE_LIMIT.limit; i += 1) {
        await expect(call(request({ action: "extend", bookingId: "b1", token: "made-up" }))).rejects.toMatchObject({
          code: "permission-denied",
        });
      }
      await call(request({ action: "extend", bookingId: "b1" }));
      expect(millis(booking("b1")["end"])).toBe(NOW + 35 * MINUTE);
    });

    it("limits requests from one address", async () => {
      for (let i = 0; i < ADDRESS_LIMIT.limit; i += 1) await status();
      await expect(status()).rejects.toMatchObject({ code: "resource-exhausted" });
    });

    it("counts requests with no address together", async () => {
      const anonymous = { ...request({ action: "status" }), rawRequest: undefined } as unknown as CallableRequest<unknown>;
      await expect(call(anonymous)).resolves.toBeDefined();
      expect(db.list("rateLimits")).toHaveLength(1);
    });

    it("starts a fresh window once the last one is over", async () => {
      for (let i = 0; i < ADDRESS_LIMIT.limit; i += 1) await status();
      vi.setSystemTime(NOW + ADDRESS_LIMIT.windowMs);
      await expect(
        runRoomsWalkUp(request({ action: "status", token: token(0, "printed") }), {
          db: db.asFirestore(),
          secret: "door-secret",
          now: () => NOW + ADDRESS_LIMIT.windowMs,
        }),
      ).resolves.toBeDefined();
    });
  });
});
