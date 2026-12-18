import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
// Shim onCall to return the raw handler, and HttpsError as an Error with `code`.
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
vi.mock("firebase-functions/v2/scheduler", () => ({
  onSchedule: (_opts: unknown, handler: unknown) => handler,
}));
vi.mock("../firebase", () => ({ getDb: vi.fn() }));

import { getDb } from "../firebase";
import { releaseMissedCheckIns } from "../scheduled/rooms-minute-tick";
import { Timestamp, createFakeFirestore } from "../testing/fake-firestore";
import { ORG_ID, seedOrganization, setRole } from "../testing/org-fixtures";
import { roomsBooking, runRoomsBooking } from "./rooms-booking";

const MINUTE = 60_000;
const NOW = Date.UTC(2026, 9, 13, 9, 0, 0);
const OFFICE = "offices/o1";

type Callable = (request: CallableRequest<unknown>) => Promise<{ bookingId: string }>;
const call = roomsBooking as unknown as Callable;

const as = (uid: string, data: unknown, token: Record<string, unknown> = {}) =>
  ({
    auth: { uid, token: { name: `Name of ${uid}`, email: `${uid}@example.com`, ...token } },
    data,
  }) as unknown as CallableRequest<unknown>;

let db: ReturnType<typeof createFakeFirestore>;

const room = (checkInRequired: boolean) => ({
  name: "Boardroom",
  capacity: 8,
  floor: null,
  amenities: [],
  order: 1,
  privacy: "organizer",
  checkIn: { required: checkInRequired, releaseAfterMinutes: 10, opensMinutesBefore: 5 },
  walkUp: { enabled: true, anonymous: false, maxMinutes: 60 },
});

function seedBooking(id: string, fields: Record<string, unknown> = {}) {
  db.seed(`${OFFICE}/bookings/${id}`, {
    roomId: "r1",
    title: "Planning",
    organizer: { uid: "u-alice", name: "Alice", email: null },
    start: Timestamp.fromMillis(NOW + 60 * MINUTE),
    end: Timestamp.fromMillis(NOW + 120 * MINUTE),
    status: "confirmed",
    source: "board",
    checkInDeadline: null,
    checkedInAt: null,
    endedAt: null,
    createdBy: "u-alice",
    ...fields,
  });
}

const booking = (id: string) => db.read(`${OFFICE}/bookings/${id}`) as Record<string, unknown>;
const millis = (value: unknown) => (value as Timestamp).toMillis();

async function expectError(promise: Promise<unknown>, code: string, message?: string) {
  await expect(promise).rejects.toMatchObject({ code, ...(message ? { message } : {}) });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db = createFakeFirestore();
  vi.mocked(getDb).mockReturnValue(db.asFirestore());
  seedOrganization(
    db,
    { "u-owner": "owner", "u-admin": "admin", "u-alice": "member", "u-bob": "member" },
    { roles: { "r-viewers": [], "r-insiders": ["rooms.book"] } },
  );
  db.seed(OFFICE, { name: "HQ", orgId: ORG_ID, timeZone: "Europe/London" });
  db.seed(`${OFFICE}/rooms/r1`, room(false));
  db.seed(`${OFFICE}/rooms/r2`, room(true));
});

describe("roomsBooking", () => {
  const create = (fields: Record<string, unknown> = {}) => ({
    action: "create",
    officeId: "o1",
    roomId: "r1",
    title: "  Design review  ",
    start: NOW + 30 * MINUTE,
    end: NOW + 90 * MINUTE,
    ...fields,
  });

  it("requires sign-in and a valid request", async () => {
    await expectError(
      call({ data: create() } as unknown as CallableRequest<unknown>),
      "unauthenticated",
    );
    await expectError(call(as("u-alice", { action: "nope" })), "invalid-argument");
    await expectError(call(as("u-alice", create({ start: 1.5 }))), "invalid-argument");
  });

  it("rethrows unexpected errors untouched", async () => {
    const failure = new Error("Firestore is down");
    vi.spyOn(db, "runTransaction").mockRejectedValueOnce(failure);
    await expect(call(as("u-alice", create()))).rejects.toBe(failure);
  });

  it("uses Firestore and the clock when no deps are given", async () => {
    await expect(runRoomsBooking(as("u-alice", create()))).resolves.toEqual({
      bookingId: expect.any(String),
    });
  });

  describe("create", () => {
    it("books the room and bumps its booking counter", async () => {
      const { bookingId } = await call(as("u-alice", create()));
      expect(booking(bookingId)).toMatchObject({
        roomId: "r1",
        title: "Design review",
        organizer: { uid: "u-alice", name: "Name of u-alice", email: "u-alice@example.com" },
        status: "confirmed",
        source: "board",
        checkInDeadline: null,
        checkedInAt: null,
        endedAt: null,
        createdBy: "u-alice",
      });
      expect(millis(booking(bookingId)["start"])).toBe(NOW + 30 * MINUTE);
      expect(millis(booking(bookingId)["end"])).toBe(NOW + 90 * MINUTE);
      expect(db.read(`${OFFICE}/rooms/r1`)?.["bookingSeq"]).toBe(1);
    });

    it("names the organizer by email, then a placeholder, when the token has no name", async () => {
      const { bookingId: byEmail } = await call(as("u-alice", create(), { name: "" }));
      expect(booking(byEmail)["organizer"]).toEqual({
        uid: "u-alice",
        name: "u-alice@example.com",
        email: "u-alice@example.com",
      });
      const { bookingId: anonymous } = await call(
        as("u-bob", create({ start: NOW + 90 * MINUTE, end: NOW + 100 * MINUTE }), {
          name: undefined,
          email: undefined,
        }),
      );
      expect(booking(anonymous)["organizer"]).toEqual({ uid: "u-bob", name: "Board user", email: null });
    });

    it("sets a check-in deadline when the room needs one, never after the end", async () => {
      const { bookingId: long } = await call(as("u-alice", create({ roomId: "r2" })));
      expect(millis(booking(long)["checkInDeadline"])).toBe(NOW + 40 * MINUTE);
      const { bookingId: short } = await call(
        as("u-alice", create({ roomId: "r2", start: NOW + 90 * MINUTE, end: NOW + 95 * MINUTE })),
      );
      expect(millis(booking(short)["checkInDeadline"])).toBe(NOW + 95 * MINUTE);
    });

    it.each([
      ["ends before it starts", { end: NOW + 30 * MINUTE }, "A booking must end after it starts."],
      ["is over 12 hours", { end: NOW + 30 * MINUTE + 12 * 60 * MINUTE + 1 }, "A booking can be at most 12 hours long."],
      ["starts in the past", { start: NOW - 6 * MINUTE }, "A booking can't start in the past."],
      ["is over a year ahead", { start: NOW + 367 * 24 * 60 * MINUTE, end: NOW + 367 * 24 * 60 * MINUTE + MINUTE }, "Rooms can be booked up to a year ahead."],
      ["has a long title", { title: "x".repeat(121) }, "Keep the title under 120 characters."],
    ])("refuses a booking that %s", async (_label, fields, message) => {
      await expectError(call(as("u-alice", create(fields))), "invalid-argument", message);
    });

    it("allows a start a few minutes ago, for booking from now", async () => {
      await expect(call(as("u-alice", create({ start: NOW - 4 * MINUTE })))).resolves.toBeDefined();
    });

    it("hides offices from people outside the organization and reports missing ones the same way", async () => {
      await expectError(call(as("u-stranger", create())), "not-found");
      await expectError(call(as("u-alice", create({ officeId: "missing" }))), "not-found");
    });

    it("refuses a role that can't book rooms", async () => {
      setRole(db, "u-alice", "r-viewers");
      await expectError(
        call(as("u-alice", create())),
        "permission-denied",
        "Your role in the organization can't book rooms.",
      );
      setRole(db, "u-alice", "r-insiders");
      await expect(call(as("u-alice", create()))).resolves.toBeDefined();
    });

    it("refuses a missing room", async () => {
      await expectError(call(as("u-alice", create({ roomId: "gone" }))), "not-found", "Room not found.");
    });

    it("refuses a clash but allows back-to-back, cancelled and other-room bookings", async () => {
      seedBooking("existing");
      seedBooking("cancelled", { start: Timestamp.fromMillis(NOW + 150 * MINUTE), end: Timestamp.fromMillis(NOW + 180 * MINUTE), status: "cancelled" });
      seedBooking("other-room", { roomId: "r2", start: Timestamp.fromMillis(NOW + 30 * MINUTE) });

      await expectError(
        call(as("u-bob", create({ start: NOW + 90 * MINUTE, end: NOW + 100 * MINUTE }))),
        "failed-precondition",
        "The room is already booked for part of that time.",
      );
      await expectError(
        call(as("u-bob", create({ start: NOW + 30 * MINUTE, end: NOW + 61 * MINUTE }))),
        "failed-precondition",
      );
      await expect(
        call(as("u-bob", create({ start: NOW + 30 * MINUTE, end: NOW + 60 * MINUTE }))),
      ).resolves.toBeDefined();
      await expect(
        call(as("u-bob", create({ start: NOW + 120 * MINUTE, end: NOW + 180 * MINUTE }))),
      ).resolves.toBeDefined();
    });
  });

  describe("descriptions and attendees", () => {
    const seedProfiles = () => {
      db.seed("users/u-bob", { email: "bob@example.com", displayName: "Bob Builder" });
      db.seed("users/u-admin", { email: "admin@example.com", displayName: "" });
      // Not in the organization.
      db.seed("users/u-eve", { email: "eve@example.com", displayName: "Eve" });
    };

    it("keeps a trimmed description, and leaves out an empty one", async () => {
      const { bookingId } = await call(as("u-alice", create({ description: "  ## Agenda\n- Plan  " })));
      expect(booking(bookingId)).toMatchObject({ description: "## Agenda\n- Plan" });
      const { bookingId: plain } = await call(
        as("u-alice", create({ start: NOW + 120 * MINUTE, end: NOW + 150 * MINUTE, description: "   " })),
      );
      expect(booking(plain)).not.toHaveProperty("description");
      expect(booking(plain)).not.toHaveProperty("attendees");
      await expectError(
        call(as("u-alice", create({ description: "x".repeat(5001) }))),
        "invalid-argument",
        "Keep the description under 5,000 characters.",
      );
    });

    it("names people in the organization from their profiles, and lists anyone else as a guest by email", async () => {
      seedProfiles();
      const { bookingId } = await call(
        as(
          "u-alice",
          create({
            attendees: [
              { uid: "u-bob" },
              { email: " Guest@Example.com " },
              // Someone in the organization typed in by address is that person.
              { email: "ADMIN@example.com" },
              // Someone outside the organization is a guest, whatever their profile says.
              { email: "eve@example.com" },
              // Each person once.
              { email: "bob@example.com" },
              { uid: "u-admin" },
              { email: "guest@example.com" },
            ],
          }),
        ),
      );
      expect(booking(bookingId)["attendees"]).toEqual([
        { uid: "u-bob", name: "Bob Builder", email: "bob@example.com" },
        { uid: null, name: "guest@example.com", email: "guest@example.com" },
        { uid: "u-admin", name: "admin@example.com", email: "admin@example.com" },
        { uid: null, name: "eve@example.com", email: "eve@example.com" },
      ]);
    });

    it("names someone without a profile as a Board user", async () => {
      const { bookingId } = await call(as("u-alice", create({ attendees: [{ uid: "u-bob" }] })));
      expect(booking(bookingId)["attendees"]).toEqual([{ uid: "u-bob", name: "Board user", email: null }]);
    });

    it("only picks people in the organization by id, and checks addresses and the limit", async () => {
      seedProfiles();
      await expectError(
        call(as("u-alice", create({ attendees: [{ uid: "u-eve" }] }))),
        "invalid-argument",
        "Only people in the organization can be picked by name. Add anyone else by email.",
      );
      await expectError(
        call(as("u-alice", create({ attendees: [{ email: "not an address" }] }))),
        "invalid-argument",
        '"not an address" isn\'t an email address.',
      );
      const many = Array.from({ length: 51 }, (_, i) => ({ email: `p${i}@example.com` }));
      await expectError(
        call(as("u-alice", create({ attendees: many }))),
        "invalid-argument",
        "A meeting can have at most 50 attendees.",
      );
      await expectError(
        call(as("u-alice", create({ attendees: [{ name: "Nobody" }] }))),
        "invalid-argument",
        "That booking request isn't valid.",
      );
    });

    it("asks guests from outside only with a role that may add people from outside", async () => {
      setRole(db, "u-alice", "r-insiders");
      await expectError(
        call(as("u-alice", create({ attendees: [{ email: "guest@example.com" }] }))),
        "permission-denied",
        "Your role can't ask people from outside the organization to meetings.",
      );
      const { bookingId } = await call(as("u-alice", create({ attendees: [{ uid: "u-bob" }] })));
      expect(booking(bookingId)["attendees"]).toEqual([{ uid: "u-bob", name: "Board user", email: null }]);
    });

    it("keeps guests already asked when a role that can't add more changes who's coming", async () => {
      const guest = { uid: null, name: "guest@example.com", email: "guest@example.com" };
      seedBooking("b1", { attendees: [guest] });
      setRole(db, "u-alice", "r-insiders");
      const update = (attendees: unknown[]) => ({
        action: "update",
        officeId: "o1",
        bookingId: "b1",
        start: NOW + 60 * MINUTE,
        end: NOW + 120 * MINUTE,
        attendees,
      });

      await call(as("u-alice", update([{ email: "guest@example.com" }, { uid: "u-bob" }])));
      expect(booking("b1")["attendees"]).toEqual([guest, { uid: "u-bob", name: "Board user", email: null }]);
      await expectError(
        call(as("u-alice", update([{ email: "new@example.com" }]))),
        "permission-denied",
        "Your role can't ask people from outside the organization to meetings.",
      );
    });

    it("finds people in the organization by address across more than one lookup", async () => {
      const emails = Array.from({ length: 35 }, (_, i) => `p${i}@example.com`);
      db.seed("users/u-bob", { email: emails[34], displayName: "Bob" });
      const { bookingId } = await call(
        as("u-alice", create({ attendees: emails.map((email) => ({ email })) })),
      );
      const attendees = booking(bookingId)["attendees"] as { uid: string | null }[];
      expect(attendees).toHaveLength(35);
      expect(attendees[34]).toEqual({ uid: "u-bob", name: "Bob", email: emails[34] });
    });

    it("changes them on an edit, and keeps them when an edit leaves them out", async () => {
      seedProfiles();
      seedBooking("b1", { description: "Old notes", attendees: [{ uid: null, name: "a@example.com", email: "a@example.com" }] });
      const update = (fields: Record<string, unknown> = {}) => ({
        action: "update",
        officeId: "o1",
        bookingId: "b1",
        start: NOW + 60 * MINUTE,
        end: NOW + 120 * MINUTE,
        ...fields,
      });
      await call(as("u-alice", update()));
      expect(booking("b1")).toMatchObject({
        description: "Old notes",
        attendees: [{ uid: null, name: "a@example.com", email: "a@example.com" }],
      });
      await call(as("u-alice", update({ description: " New notes ", attendees: [{ uid: "u-bob" }] })));
      expect(booking("b1")).toMatchObject({
        description: "New notes",
        attendees: [{ uid: "u-bob", name: "Bob Builder", email: "bob@example.com" }],
      });
      await call(as("u-alice", update({ description: "", attendees: [] })));
      expect(booking("b1")).toMatchObject({ description: "", attendees: [] });
      // Only the organizer and admins change them.
      await expectError(call(as("u-bob", update({ description: "Mine now" }))), "permission-denied");
      await expectError(
        call(as("u-alice", update({ attendees: [{ uid: "u-eve" }] }))),
        "invalid-argument",
        "Only people in the organization can be picked by name. Add anyone else by email.",
      );
    });
  });

  describe("cancel", () => {
    const cancel = { action: "cancel", officeId: "o1", bookingId: "b1" };

    it("lets the organizer and admins cancel, but not other members", async () => {
      seedBooking("b1");
      await expectError(call(as("u-bob", cancel)), "permission-denied");
      await call(as("u-alice", cancel));
      expect(booking("b1")).toMatchObject({ status: "cancelled" });
      expect(millis(booking("b1")["endedAt"])).toBe(NOW);
      expect(db.read(`${OFFICE}/rooms/r1`)?.["bookingSeq"]).toBe(1);

      seedBooking("b2");
      await call(as("u-admin", { ...cancel, bookingId: "b2" }));
      seedBooking("b3");
      await call(as("u-owner", { ...cancel, bookingId: "b3" }));
      expect(booking("b3")).toMatchObject({ status: "cancelled" });
    });

    it("doesn't let room managers cancel other people's bookings", async () => {
      setRole(db, "u-bob", "roomManager");
      seedBooking("b1");
      await expectError(
        call(as("u-bob", cancel)),
        "permission-denied",
        "Only the person who booked the room, or someone whose role manages everyone's bookings, can change this booking.",
      );
    });

    it("refuses missing, finished and started bookings", async () => {
      await expectError(call(as("u-alice", cancel)), "not-found", "Booking not found.");
      seedBooking("b1", { status: "released" });
      await expectError(call(as("u-alice", cancel)), "failed-precondition", "This booking was already released.");
      seedBooking("b1", { start: Timestamp.fromMillis(NOW) });
      await expectError(call(as("u-alice", cancel)), "failed-precondition", "This meeting has started. End it instead.");
    });

    it("refuses a booking whose room was deleted", async () => {
      seedBooking("b1", { roomId: "gone" });
      await expectError(call(as("u-alice", cancel)), "not-found", "Room not found.");
    });
  });

  describe("meetings from Google Calendar", () => {
    beforeEach(() => seedBooking("b1", { source: "google", organizer: { uid: null, name: "Grace", email: null } }));

    it("are moved and called off in Google, not Board", async () => {
      const message = "This meeting comes from Google Calendar. Change it there.";
      await expectError(call(as("u-admin", { action: "cancel", officeId: "o1", bookingId: "b1" })), "failed-precondition", message);
      await expectError(
        call(as("u-admin", { action: "extend", officeId: "o1", bookingId: "b1", end: NOW + 150 * MINUTE })),
        "failed-precondition",
        message,
      );
      await expectError(
        call(as("u-admin", { action: "update", officeId: "o1", bookingId: "b1", start: NOW + 90 * MINUTE, end: NOW + 150 * MINUTE })),
        "failed-precondition",
        message,
      );
    });

    it("can still be ended early in Board, to free the room", async () => {
      seedBooking("b1", { source: "google", start: Timestamp.fromMillis(NOW - 10 * MINUTE) });
      await call(as("u-admin", { action: "end", officeId: "o1", bookingId: "b1" }));
      expect(booking("b1")).toMatchObject({ status: "ended" });
    });
  });

  describe("end", () => {
    const end = { action: "end", officeId: "o1", bookingId: "b1" };

    it("ends a meeting that's on now", async () => {
      seedBooking("b1", {
        start: Timestamp.fromMillis(NOW - 10 * MINUTE),
        checkInDeadline: Timestamp.fromMillis(NOW + MINUTE),
      });
      await call(as("u-alice", end));
      expect(booking("b1")).toMatchObject({ status: "ended", checkInDeadline: null });
      expect(millis(booking("b1")["end"])).toBe(NOW);
    });

    it("refuses meetings that haven't started or are over", async () => {
      seedBooking("b1");
      await expectError(call(as("u-alice", end)), "failed-precondition", "This meeting hasn't started. Cancel it instead.");
      seedBooking("b1", { start: Timestamp.fromMillis(NOW - 60 * MINUTE), end: Timestamp.fromMillis(NOW) });
      await expectError(call(as("u-alice", end)), "failed-precondition", "This meeting is already over.");
    });

    it("is for the organizer or an admin", async () => {
      seedBooking("b1", { start: Timestamp.fromMillis(NOW - 10 * MINUTE) });
      await expectError(call(as("u-bob", end)), "permission-denied");
    });
  });

  describe("extend", () => {
    const extend = (minutes: number) => ({
      action: "extend",
      officeId: "o1",
      bookingId: "b1",
      end: NOW + minutes * MINUTE,
    });

    it("moves the end later when the room is free, ignoring the booking itself", async () => {
      seedBooking("b1");
      await call(as("u-alice", extend(150)));
      expect(millis(booking("b1")["end"])).toBe(NOW + 150 * MINUTE);
    });

    it("refuses a clash with the next booking", async () => {
      seedBooking("b1");
      seedBooking("next", { start: Timestamp.fromMillis(NOW + 140 * MINUTE), end: Timestamp.fromMillis(NOW + 200 * MINUTE) });
      await expectError(call(as("u-alice", extend(150))), "failed-precondition", "The room is already booked for part of that time.");
      await expect(call(as("u-alice", extend(140)))).resolves.toBeDefined();
    });

    it("refuses an earlier end, a finished meeting and over-long bookings", async () => {
      seedBooking("b1");
      await expectError(call(as("u-alice", extend(120))), "invalid-argument", "The new end must be later than the current one.");
      await expectError(call(as("u-alice", extend(60 + 12 * 60 + 1))), "invalid-argument", "A booking can be at most 12 hours long.");
      seedBooking("b1", { start: Timestamp.fromMillis(NOW - 60 * MINUTE), end: Timestamp.fromMillis(NOW) });
      await expectError(call(as("u-alice", extend(30))), "failed-precondition", "This meeting is already over.");
    });

    it("is for the organizer or an admin", async () => {
      seedBooking("b1");
      await expectError(call(as("u-bob", extend(150))), "permission-denied");
    });

    it("moves a check-in deadline that was cut short by the old end", async () => {
      // Shorter than the room's 10-minute grace, so the deadline starts at the end.
      const { bookingId } = await call(as("u-alice", create({ roomId: "r2", start: NOW + 30 * MINUTE, end: NOW + 35 * MINUTE })));
      expect(millis(booking(bookingId)["checkInDeadline"])).toBe(NOW + 35 * MINUTE);

      await call(as("u-alice", { ...extend(60), bookingId }));
      expect(millis(booking(bookingId)["checkInDeadline"])).toBe(NOW + 40 * MINUTE);

      const tick = (minutes: number) => releaseMissedCheckIns({ db: db.asFirestore(), now: () => NOW + minutes * MINUTE });
      await expect(tick(36)).resolves.toBe(0);
      expect(booking(bookingId)).toMatchObject({ status: "confirmed" });
      await expect(tick(40)).resolves.toBe(1);
    });

    it("keeps a check-in deadline that wasn't cut short, and leaves none where none is due", async () => {
      // Set while the room's grace was 5 minutes, not the 10 it is now.
      seedBooking("b1", { roomId: "r2", checkInDeadline: Timestamp.fromMillis(NOW + 65 * MINUTE) });
      await call(as("u-alice", extend(150)));
      expect(millis(booking("b1")["checkInDeadline"])).toBe(NOW + 65 * MINUTE);

      seedBooking("b1", { roomId: "r2", checkedInAt: Timestamp.fromMillis(NOW), checkInDeadline: null });
      await call(as("u-alice", extend(150)));
      expect(booking("b1")).toMatchObject({ checkInDeadline: null });
    });
  });

  describe("update", () => {
    const update = (start: number, end: number, fields: Record<string, unknown> = {}) => ({
      action: "update",
      officeId: "o1",
      bookingId: "b1",
      start: NOW + start * MINUTE,
      end: NOW + end * MINUTE,
      ...fields,
    });

    it("moves a booking to another time, keeping its title unless given a new one", async () => {
      seedBooking("b1");
      await call(as("u-alice", update(24 * 60, 24 * 60 + 90)));
      expect(booking("b1")).toMatchObject({ title: "Planning", status: "confirmed" });
      expect(millis(booking("b1")["start"])).toBe(NOW + 24 * 60 * MINUTE);
      expect(millis(booking("b1")["end"])).toBe(NOW + (24 * 60 + 90) * MINUTE);
      expect(db.read(`${OFFICE}/rooms/r1`)).toMatchObject({ bookingSeq: 1 });

      await call(as("u-alice", update(30, 45, { title: "  Retro  " })));
      expect(booking("b1")).toMatchObject({ title: "Retro" });
      await expectError(
        call(as("u-alice", update(30, 45, { title: "x".repeat(121) }))),
        "invalid-argument",
        "Keep the title under 120 characters.",
      );
    });

    it("refuses a clash, but not with the booking itself or across a back-to-back edge", async () => {
      seedBooking("b1");
      seedBooking("next", { start: Timestamp.fromMillis(NOW + 180 * MINUTE), end: Timestamp.fromMillis(NOW + 240 * MINUTE) });
      await expectError(call(as("u-alice", update(150, 200))), "failed-precondition", "The room is already booked for part of that time.");
      await expect(call(as("u-alice", update(90, 180)))).resolves.toBeDefined();
    });

    it("checks the new times as it would for a new booking", async () => {
      seedBooking("b1");
      await expectError(call(as("u-alice", update(90, 90))), "invalid-argument", "A booking must end after it starts.");
      await expectError(call(as("u-alice", update(30, 30 + 12 * 60 + 1))), "invalid-argument", "A booking can be at most 12 hours long.");
      await expectError(call(as("u-alice", update(-10, 30))), "invalid-argument", "A booking can't start in the past.");
      await expectError(call(as("u-alice", update(367 * 24 * 60, 367 * 24 * 60 + 30))), "invalid-argument", "Rooms can be booked up to a year ahead.");
    });

    it("moves only the end of a meeting that's on now", async () => {
      seedBooking("b1", { start: Timestamp.fromMillis(NOW - 10 * MINUTE), end: Timestamp.fromMillis(NOW + 20 * MINUTE) });
      await expectError(call(as("u-alice", update(0, 40))), "failed-precondition", "This meeting has started, so only its end can move.");
      await expectError(call(as("u-alice", update(-10, 0))), "invalid-argument", "To finish the meeting now, end it instead.");
      await expectError(call(as("u-alice", update(-10, 12 * 60))), "invalid-argument", "A booking can be at most 12 hours long.");
      await call(as("u-alice", update(-10, 5)));
      expect(millis(booking("b1")["end"])).toBe(NOW + 5 * MINUTE);
      expect(millis(booking("b1")["start"])).toBe(NOW - 10 * MINUTE);
    });

    it("refuses a meeting that's over, and other members' bookings", async () => {
      seedBooking("b1");
      await expectError(call(as("u-bob", update(90, 150))), "permission-denied");
      await expect(call(as("u-admin", update(90, 150)))).resolves.toBeDefined();
      seedBooking("b1", { start: Timestamp.fromMillis(NOW - 60 * MINUTE), end: Timestamp.fromMillis(NOW) });
      await expectError(call(as("u-alice", update(30, 60))), "failed-precondition", "This meeting is already over.");
    });

    it("carries a check-in deadline with the start, keeping the grace it was booked with", async () => {
      // Set while the room's grace was 5 minutes, not the 10 it is now.
      seedBooking("b1", { roomId: "r2", checkInDeadline: Timestamp.fromMillis(NOW + 65 * MINUTE) });
      await call(as("u-alice", update(120, 180)));
      expect(millis(booking("b1")["checkInDeadline"])).toBe(NOW + 125 * MINUTE);
      // Shortened to less than the grace: the deadline is cut to the end…
      await call(as("u-alice", update(120, 123)));
      expect(millis(booking("b1")["checkInDeadline"])).toBe(NOW + 123 * MINUTE);
      // …and worked out again, with the room's grace now, once it's longer again.
      await call(as("u-alice", update(150, 210)));
      expect(millis(booking("b1")["checkInDeadline"])).toBe(NOW + 160 * MINUTE);
    });

    it("leaves no deadline where none is due", async () => {
      seedBooking("b1", { roomId: "r2", checkedInAt: Timestamp.fromMillis(NOW), checkInDeadline: null });
      await call(as("u-alice", update(90, 150)));
      expect(booking("b1")).toMatchObject({ checkInDeadline: null });
    });
  });

  describe("checkIn", () => {
    const checkIn = { action: "checkIn", officeId: "o1", bookingId: "b1" };

    it("lets any member check in once it opens", async () => {
      seedBooking("b1", {
        roomId: "r2",
        start: Timestamp.fromMillis(NOW + 5 * MINUTE),
        checkInDeadline: Timestamp.fromMillis(NOW + 15 * MINUTE),
      });
      await call(as("u-bob", checkIn));
      expect(booking("b1")).toMatchObject({ checkInDeadline: null });
      expect(millis(booking("b1")["checkedInAt"])).toBe(NOW);
      await expectError(call(as("u-bob", checkIn)), "failed-precondition", "Someone has already checked in.");
    });

    it("refuses before check-in opens, after the deadline and after the meeting", async () => {
      seedBooking("b1", { roomId: "r2", start: Timestamp.fromMillis(NOW + 6 * MINUTE) });
      await expectError(call(as("u-bob", checkIn)), "failed-precondition", "Check-in hasn't opened yet.");
      seedBooking("b1", {
        roomId: "r2",
        start: Timestamp.fromMillis(NOW - 10 * MINUTE),
        checkInDeadline: Timestamp.fromMillis(NOW),
      });
      await expectError(call(as("u-bob", checkIn)), "failed-precondition", "Too late to check in: the room is being given back.");
      seedBooking("b1", { start: Timestamp.fromMillis(NOW - 60 * MINUTE), end: Timestamp.fromMillis(NOW) });
      await expectError(call(as("u-bob", checkIn)), "failed-precondition", "This meeting is already over.");
    });

    it("works without a deadline on rooms that don't need check-in", async () => {
      seedBooking("b1", { start: Timestamp.fromMillis(NOW - 10 * MINUTE) });
      await call(as("u-bob", checkIn));
      expect(millis(booking("b1")["checkedInAt"])).toBe(NOW);
    });
  });

  describe("meetings and Board tasks", () => {
    const tasksOf = (boardId: string): Record<string, unknown>[] =>
      db
        .list(`boards/${boardId}/tasks`)
        .map((path) => ({ id: path.split("/").pop(), ...(db.read(path) as Record<string, unknown>) }));

    beforeEach(() => {
      seedBooking("b1");
      db.seed("boards/board1", {
        title: "Product",
        ownerId: "u-alice",
        collaborators: ["u-bob"],
        archivalListIds: ["done"],
      });
      db.seed("boards/board1/lists/done", { title: "Done", order: "a0" });
      db.seed("boards/board1/lists/todo", { title: "To do", order: "a1" });
      db.seed("boards/board1/lists/later", { title: "Later", order: "a2" });
      db.seed("boards/board1/tasks/t1", { title: "Roadmap", listId: "todo", order: "a0", archive: false });
      db.seed("boards/board1/tasks/t2", { title: "Hiring", listId: "todo", order: "a1", archive: false });
      db.seed("boards/secret", { title: "Secret", ownerId: "u-owner", collaborators: [] });
      db.seed("boards/bare", { title: "Bare", ownerId: "u-alice", collaborators: [] });
    });

    describe("setAgenda", () => {
      const setAgenda = (agenda: unknown, bookingId = "b1") => ({
        action: "setAgenda",
        officeId: "o1",
        bookingId,
        agenda,
      });
      const agenda = (fields: Record<string, unknown> = {}) => ({
        boardId: "board1",
        taskIds: ["t2", "t1", "t2"],
        showOnDisplay: true,
        ...fields,
      });

      it("copies the tasks' titles onto the booking, and clears them", async () => {
        await call(as("u-alice", setAgenda(agenda())));

        expect(booking("b1")["agenda"]).toEqual({
          boardId: "board1",
          items: [
            { taskId: "t2", title: "Hiring" },
            { taskId: "t1", title: "Roadmap" },
          ],
          showOnDisplay: true,
        });
        expect(db.read(`${OFFICE}/rooms/r1`)?.["bookingSeq"]).toBe(1);

        await call(as("u-alice", setAgenda(agenda({ taskIds: [], showOnDisplay: false }))));
        expect(booking("b1")["agenda"]).toEqual({ boardId: "board1", items: [], showOnDisplay: false });
        // An admin who can't open the board can still take it off the meeting.
        await call(as("u-admin", setAgenda(null)));
        expect(booking("b1")["agenda"]).toBeNull();
      });

      it("needs the organizer or an admin, and a meeting that isn't over", async () => {
        await expectError(
          call(as("u-bob", setAgenda(agenda()))),
          "permission-denied",
          "Only the person who booked the room, or someone whose role manages everyone's bookings, can change this booking.",
        );
        seedBooking("past", { start: Timestamp.fromMillis(NOW - 60 * MINUTE), end: Timestamp.fromMillis(NOW) });
        await expectError(
          call(as("u-alice", setAgenda(null, "past"))),
          "failed-precondition",
          "This meeting is already over.",
        );
        await expectError(
          call(as("u-stranger", setAgenda(agenda()))),
          "not-found",
          "Office not found, or you're not in its organization.",
        );
      });

      it("only takes tasks from a board the organizer can open", async () => {
        const noBoard = "Board not found, or you're not one of its members.";
        await expectError(call(as("u-alice", setAgenda(agenda({ boardId: "secret" })))), "not-found", noBoard);
        await expectError(call(as("u-alice", setAgenda(agenda({ boardId: "missing" })))), "not-found", noBoard);
        await expectError(
          call(as("u-alice", setAgenda(agenda({ taskIds: ["t1", "gone"] })))),
          "not-found",
          "Some of those tasks aren't on the board any more.",
        );
        const many = Array.from({ length: 11 }, (_, index) => `t${index}`);
        await expectError(
          call(as("u-alice", setAgenda(agenda({ taskIds: many })))),
          "invalid-argument",
          "An agenda can have at most 10 tasks.",
        );
      });
    });

    describe("captureActionItems", () => {
      const capture = (fields: Record<string, unknown> = {}) => ({
        action: "captureActionItems",
        officeId: "o1",
        bookingId: "b1",
        boardId: null,
        list: null,
        titles: ["  Send the notes ", "", "Book the venue"],
        ...fields,
      });

      it("adds them to the agenda's board, at the bottom of its first list", async () => {
        seedBooking("b1", {
          agenda: { boardId: "board1", items: [], showOnDisplay: false },
          status: "ended",
        });
        await call(as("u-bob", capture()));

        const created = tasksOf("board1").filter((task) => task.id !== "t1" && task.id !== "t2");
        expect(created).toHaveLength(2);
        const [first, second] = created.sort((a, b) => String(a["order"]).localeCompare(String(b["order"])));
        expect(first).toMatchObject({
          title: "Send the notes",
          listId: "todo",
          archive: false,
          createdBy: "u-bob",
          description: "<p>An action item from “Planning” in Boardroom.</p>",
        });
        expect(String(first!["order"]) > "a1").toBe(true);
        expect(second).toMatchObject({ title: "Book the venue", listId: "todo" });
        expect(booking("b1")["actionItems"]).toEqual([
          { boardId: "board1", taskId: first!.id, title: "Send the notes" },
          { boardId: "board1", taskId: second!.id, title: "Book the venue" },
        ]);

        await call(as("u-alice", capture({ list: "later", titles: ["Follow up"] })));
        expect(booking("b1")["actionItems"]).toHaveLength(3);
        expect(tasksOf("board1").find((task) => task["title"] === "Follow up")).toMatchObject({ listId: "later" });
      });

      it("takes a board and a list by name, and names the meeting in each task", async () => {
        seedBooking("b1", { title: "" });
        await call(as("u-alice", capture({ boardId: "board1", list: "LATER", titles: ["<Ship it>"] })));
        expect(tasksOf("board1").find((task) => task["title"] === "<Ship it>")).toMatchObject({
          listId: "later",
          description: "<p>An action item from “Untitled meeting” in Boardroom.</p>",
        });
      });

      it("explains what it can't do", async () => {
        await expectError(call(as("u-alice", capture())), "invalid-argument", "Pick a board to add the action items to.");
        await expectError(call(as("u-alice", capture({ titles: [" "] }))), "invalid-argument", "Add at least one action item.");
        await expectError(
          call(as("u-alice", capture({ titles: ["x".repeat(71)] }))),
          "invalid-argument",
          "Keep each action item to 70 characters: it becomes a task's title.",
        );
        await expectError(
          call(as("u-alice", capture({ boardId: "board1", list: "Someday" }))),
          "not-found",
          'No list called "Someday" on that board.',
        );
        await expectError(
          call(as("u-alice", capture({ boardId: "bare" }))),
          "not-found",
          "That board has no lists to add tasks to yet.",
        );
        await expectError(
          call(as("u-alice", capture({ boardId: "secret" }))),
          "not-found",
          "Board not found, or you're not one of its members.",
        );
        await expectError(call(as("u-alice", capture({ bookingId: "gone" }))), "not-found", "Booking not found.");
        seedBooking("cancelled", { status: "cancelled" });
        await expectError(
          call(as("u-alice", capture({ bookingId: "cancelled" }))),
          "failed-precondition",
          "This booking was cancelled.",
        );
        seedBooking("orphan", { roomId: "gone" });
        await expectError(call(as("u-alice", capture({ bookingId: "orphan" }))), "not-found", "Room not found.");
      });

      it("keeps to the meeting's and the list's limits", async () => {
        const items = Array.from({ length: 29 }, (_, index) => ({ boardId: "board1", taskId: `x${index}`, title: "x" }));
        seedBooking("b1", { actionItems: items });
        await expectError(
          call(as("u-alice", capture({ boardId: "board1" }))),
          "invalid-argument",
          "A meeting can have at most 30 action items, and this one has 29.",
        );

        seedBooking("b1");
        for (let index = 0; index < 17; index += 1) {
          db.seed(`boards/board1/tasks/full${index}`, { title: "Busy", listId: "todo", order: `b${index}`, archive: false });
        }
        // 19 active tasks: room for one more.
        await expectError(
          call(as("u-alice", capture({ boardId: "board1" }))),
          "failed-precondition",
          'The list "To do" only has room for 1 more task (max 20 active tasks). Add fewer, or finish, archive or move some tasks first.',
        );
        db.seed("boards/board1/tasks/full17", { title: "Busy", listId: "todo", order: "c", archive: false });
        await expectError(
          call(as("u-alice", capture({ boardId: "board1" }))),
          "failed-precondition",
          'The list "To do" is full (max 20 active tasks). Finish, archive or move some tasks first.',
        );
        await call(as("u-alice", capture({ boardId: "board1", list: "Done" })));
        expect(tasksOf("board1").filter((task) => task["listId"] === "done")).toEqual([
          expect.objectContaining({ archive: true }),
          expect.objectContaining({ archive: true }),
        ]);
      });

      it("checks the meeting's limit again as it records them, and takes back the tasks of a capture that lost", async () => {
        const items = Array.from({ length: 29 }, (_, index) => ({ boardId: "board1", taskId: `x${index}`, title: "x" }));
        seedBooking("b1", { actionItems: items });
        // Another capture adds the thirtieth item while this one creates its task.
        const batch = db.batch.bind(db);
        vi.spyOn(db, "batch").mockImplementationOnce(() => {
          const tasks = batch();
          const commit = tasks.commit.bind(tasks);
          tasks.commit = async () => {
            const result = await commit();
            const path = `${OFFICE}/bookings/b1`;
            db.seed(path, { ...db.read(path), actionItems: [...items, { boardId: "board1", taskId: "y", title: "y" }] });
            return result;
          };
          return tasks;
        });

        await expectError(
          call(as("u-alice", capture({ boardId: "board1", titles: ["One more"] }))),
          "invalid-argument",
          "A meeting can have at most 30 action items, and this one has 30.",
        );
        expect(booking("b1")["actionItems"]).toHaveLength(30);
        expect(tasksOf("board1").find((task) => task["title"] === "One more")).toBeUndefined();
      });

      it("takes back the tasks of a capture it couldn't record", async () => {
        seedBooking("b1");
        const failure = new Error("Firestore is down");
        vi.spyOn(db, "runTransaction").mockRejectedValueOnce(failure);

        await expect(call(as("u-alice", capture({ boardId: "board1", titles: ["Lost"] })))).rejects.toBe(failure);
        expect(booking("b1")["actionItems"] ?? []).toHaveLength(0);
        expect(tasksOf("board1").find((task) => task["title"] === "Lost")).toBeUndefined();
      });

      it("says how many fit when there's room for some", async () => {
        for (let index = 0; index < 16; index += 1) {
          db.seed(`boards/board1/tasks/full${index}`, { title: "Busy", listId: "todo", order: `b${index}`, archive: false });
        }
        await expectError(
          call(as("u-alice", capture({ boardId: "board1", titles: ["a", "b", "c"] }))),
          "failed-precondition",
          'The list "To do" only has room for 2 more tasks (max 20 active tasks). Add fewer, or finish, archive or move some tasks first.',
        );
      });

      it("rethrows failures that aren't about the list", async () => {
        const failure = new Error("Firestore is down");
        vi.spyOn(db, "batch").mockImplementationOnce(() => {
          throw failure;
        });
        await expect(call(as("u-alice", capture({ boardId: "board1" })))).rejects.toBe(failure);
      });
    });
  });
});
