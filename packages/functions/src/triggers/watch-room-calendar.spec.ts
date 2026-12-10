import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("firebase-functions/v2/firestore", () => ({
  onDocumentWritten: (_opts: unknown, handler: unknown) => handler,
}));
vi.mock("../google/config", () => ({ GOOGLE_OAUTH_CLIENT_SECRET: {}, ROOMS_TOKEN_KEY: {} }));
const resolved = vi.hoisted(() => ({ deps: undefined as unknown }));
vi.mock("../google/deps", () => ({ resolveGoogleDeps: () => resolved.deps }));
const enqueueTask = vi.hoisted(() => vi.fn());
vi.mock("firebase-admin/functions", () => ({
  getFunctions: () => ({ taskQueue: () => ({ enqueue: enqueueTask }) }),
}));

import { logger } from "firebase-functions/v2";
import type { RoomCalendarLink } from "@blotch/model";
import { GOOGLE_CONNECTIONS } from "../google/oauth";
import { CALENDAR_CHANNELS } from "../google/watch";
import type { RoomDoc } from "../rooms/room-data";
import { createFakeFirestore } from "../testing/fake-firestore";
import { createFakeGoogleCalendar, type FakeGoogleCalendar } from "../testing/fake-google-calendar";
import { bookingDoc, CALENDAR_ID, googleDeps, HOUR, NOW, seedGoogleOffice, writableCalendar } from "../testing/google-fixtures";
import { runWatchRoomCalendar, watchRoomCalendar } from "./watch-room-calendar";

const ROOM = { officeId: "o1", roomId: "r1" };
const SYNC_PATH = "calendarSync/o1__r1";
const ROOM_PATH = "offices/o1/rooms/r1";
const OTHER: RoomCalendarLink = { id: "team@example.com", name: "Team", access: "reader" };
const room = (calendar: RoomCalendarLink | null) => ({ name: "Boardroom", calendar }) as RoomDoc;

let db: ReturnType<typeof createFakeFirestore>;
let google: FakeGoogleCalendar;
const enqueueSync = vi.fn(async () => undefined);
/** Writes the room, then runs the trigger for that write. */
async function change(before: RoomDoc | undefined, after: RoomDoc | undefined) {
  if (after) db.seed(ROOM_PATH, after);
  else await db.asFirestore().doc(ROOM_PATH).delete();
  await runWatchRoomCalendar(ROOM, before, after, { enqueueSync });
}

beforeEach(() => {
  vi.clearAllMocks();
  enqueueTask.mockResolvedValue(undefined);
  db = createFakeFirestore();
  google = createFakeGoogleCalendar(() => NOW);
  resolved.deps = googleDeps(db, google);
  seedGoogleOffice(db);
});

describe("watchRoomCalendar", () => {
  it("ignores room changes that leave its calendar alone", async () => {
    await change(room(writableCalendar), { ...room(writableCalendar), name: "Big room" });
    await change(room(null), room(null));
    expect(google.fetch).not.toHaveBeenCalled();
    expect(db.read(SYNC_PATH)).toBeUndefined();
  });

  it("watches a newly linked calendar and syncs it", async () => {
    await change(room(null), room(writableCalendar));

    expect(db.read(SYNC_PATH)).toEqual({
      ...ROOM,
      calendarId: CALENDAR_ID,
      channel: { id: google.channels[0]!.id, resourceId: "resource-1", expiration: expect.any(Number) },
      leaseUntil: 0,
      dirty: false,
    });
    expect(enqueueSync).toHaveBeenCalledWith(ROOM, NOW);
    expect(logger.info).toHaveBeenCalledWith("Room calendar linked", { ...ROOM, removed: 0, released: 0 });
  });

  it("still syncs when Google won't open a channel", async () => {
    await db.asFirestore().doc(`${GOOGLE_CONNECTIONS}/o1`).delete();
    db.seed(ROOM_PATH, room(writableCalendar));
    await runWatchRoomCalendar(ROOM, undefined, room(writableCalendar));
    expect(logger.warn).toHaveBeenCalledWith("Couldn't watch a room's calendar for changes", expect.objectContaining(ROOM));
    expect(db.read(SYNC_PATH)?.["channel"]).toBeNull();
    expect(enqueueTask).toHaveBeenCalledWith(ROOM, expect.objectContaining({ id: expect.stringMatching(/^sync-/) }));
  });

  it("swaps the channel and meetings when the room moves to another calendar", async () => {
    await change(room(null), room(writableCalendar));
    const first = google.channels[0]!.id;
    db.seed("offices/o1/bookings/g1", bookingDoc({ source: "google", google: { calendarId: CALENDAR_ID, eventId: "e" } }));
    google.addEvent(CALENDAR_ID, { id: "board-event" });
    db.seed("offices/o1/bookings/b1", bookingDoc({ google: { calendarId: CALENDAR_ID, eventId: "board-event" } }));
    const done = { calendarId: CALENDAR_ID, eventId: "done" };
    db.seed("offices/o1/bookings/b2", bookingDoc({ google: done, start: NOW - 2 * HOUR, end: NOW - HOUR }));

    await change(room(writableCalendar), room(OTHER));

    expect(google.stopped).toEqual([{ id: first, resourceId: "resource-1" }]);
    expect(db.read("offices/o1/bookings/g1")).toBeUndefined();
    // Board's own booking leaves the old calendar, for the first sync to put on the new one.
    expect(google.event(CALENDAR_ID, "board-event")?.status).toBe("cancelled");
    expect(db.read("offices/o1/bookings/b1")?.["google"]).toBeNull();
    expect(db.read("offices/o1/bookings/b2")?.["google"]).toEqual(done);
    expect(db.read(SYNC_PATH)).toMatchObject({ calendarId: OTHER.id, channel: { resourceId: "resource-2" } });
    expect(db.list(CALENDAR_CHANNELS)).toEqual([`${CALENDAR_CHANNELS}/${google.channels[1]!.id}`]);
    expect(logger.info).toHaveBeenLastCalledWith("Room calendar linked", { ...ROOM, removed: 1, released: 1 });
  });

  it("takes bookings off every calendar the room left, even one whose change it skipped as out of date", async () => {
    const THIRD: RoomCalendarLink = { id: "third@example.com", name: "Third", access: "writer" };
    const kept = { calendarId: THIRD.id, eventId: "kept" };
    const linked = () => {
      google.addEvent(CALENDAR_ID, { id: "board-event" });
      db.seed("offices/o1/bookings/b1", bookingDoc({ google: { calendarId: CALENDAR_ID, eventId: "board-event" } }));
      db.seed("offices/o1/bookings/g1", bookingDoc({ source: "google", google: { calendarId: CALENDAR_ID, eventId: "e" } }));
      db.seed("offices/o1/bookings/b3", bookingDoc({ google: kept }));
      db.seed("offices/o1/bookings/g3", bookingDoc({ source: "google", google: kept }));
    };
    const leftOnlyThird = () => {
      expect(google.event(CALENDAR_ID, "board-event")?.status).toBe("cancelled");
      expect(db.read("offices/o1/bookings/b1")?.["google"]).toBeNull();
      expect(db.read("offices/o1/bookings/g1")).toBeUndefined();
      expect(db.read("offices/o1/bookings/b3")?.["google"]).toEqual(kept);
      expect(db.read("offices/o1/bookings/g3")).toBeDefined();
    };
    await change(room(null), room(writableCalendar));

    // Moved to OTHER, then to THIRD, before the move to OTHER was handled: that change does nothing.
    linked();
    db.seed(ROOM_PATH, room(THIRD));
    await runWatchRoomCalendar(ROOM, room(writableCalendar), room(OTHER), { enqueueSync });
    expect(db.read("offices/o1/bookings/b1")?.["google"]).toEqual({ calendarId: CALENDAR_ID, eventId: "board-event" });
    await change(room(OTHER), room(THIRD));
    leftOnlyThird();

    // The same when the skipped change unlinked the room.
    linked();
    db.seed(ROOM_PATH, room(THIRD));
    await runWatchRoomCalendar(ROOM, room(writableCalendar), room(null), { enqueueSync });
    await change(room(null), room(THIRD));
    leftOnlyThird();
  });

  it("moves a Board booking off the old calendar even when Google won't remove its event", async () => {
    await change(room(null), room(writableCalendar));
    db.seed("offices/o1/bookings/b1", bookingDoc({ google: { calendarId: CALENDAR_ID, eventId: "board-event" } }));
    google.failures.push({ match: "/events/board-event", status: 403, reason: "forbidden" });

    await change(room(writableCalendar), room(null));

    expect(logger.warn).toHaveBeenCalledWith(
      "Couldn't take a booking off a room's old calendar",
      expect.objectContaining({ ...ROOM, bookingId: "b1" }),
    );
    expect(db.read("offices/o1/bookings/b1")?.["google"]).toBeNull();
    expect(logger.info).toHaveBeenLastCalledWith("Room calendar unlinked", { ...ROOM, removed: 0, released: 1 });
  });

  it("stops watching an unlinked calendar and takes its meetings off the room", async () => {
    await change(room(null), room(writableCalendar));
    db.seed("offices/o1/bookings/g1", bookingDoc({ source: "google", start: NOW + HOUR }));

    await change(room(writableCalendar), room(null));

    expect(google.stopped).toHaveLength(1);
    expect(db.read(SYNC_PATH)).toBeUndefined();
    expect(db.read("offices/o1/bookings/g1")).toBeUndefined();
    expect(logger.info).toHaveBeenLastCalledWith("Room calendar unlinked", { ...ROOM, removed: 1, released: 0 });

    await change(room(OTHER), room(null));
    expect(logger.info).toHaveBeenLastCalledWith("Room calendar unlinked", { ...ROOM, removed: 0, released: 0 });
  });

  it("leaves a change the room has since moved on from to the newer one", async () => {
    db.seed(ROOM_PATH, room(OTHER));
    await runWatchRoomCalendar(ROOM, room(null), room(writableCalendar), { enqueueSync });
    expect(google.fetch).not.toHaveBeenCalled();
    expect(db.read(SYNC_PATH)).toBeUndefined();

    // Moved on while this change was being handled: the newer one already set the room up,
    // and sees to the old calendar's bookings.
    await change(room(null), room(writableCalendar));
    const link = { calendarId: CALENDAR_ID, eventId: "board-event" };
    db.seed("offices/o1/bookings/g1", bookingDoc({ source: "google", google: { calendarId: CALENDAR_ID, eventId: "e" } }));
    db.seed("offices/o1/bookings/b1", bookingDoc({ google: link }));
    const newer = { ...ROOM, calendarId: OTHER.id, channel: null, leaseUntil: 0, dirty: false };
    db.seed(ROOM_PATH, room(null));
    const fetch = google.fetch;
    resolved.deps = {
      ...googleDeps(db, google),
      fetch: async (...args: Parameters<typeof fetch>) => {
        db.seed(ROOM_PATH, room(OTHER));
        db.seed(SYNC_PATH, newer);
        return fetch(...args);
      },
    };
    enqueueSync.mockClear();

    await runWatchRoomCalendar(ROOM, room(writableCalendar), room(null), { enqueueSync });

    expect(db.read(SYNC_PATH)).toEqual(newer);
    expect(enqueueSync).not.toHaveBeenCalled();
    expect(db.read("offices/o1/bookings/g1")).toBeDefined();
    expect(db.read("offices/o1/bookings/b1")?.["google"]).toEqual(link);
    expect(logger.info).toHaveBeenLastCalledWith("Room calendar unlinked", { ...ROOM, removed: 0, released: 0 });
  });

  it("leaves the channel of a calendar linked just after it checked the room to that newer change", async () => {
    await change(room(null), room(writableCalendar));
    const newer = {
      ...ROOM,
      calendarId: OTHER.id,
      channel: { id: "other-channel", resourceId: "other-resource", expiration: NOW + 24 * HOUR },
      leaseUntil: 0,
      dirty: false,
    };
    db.seed(ROOM_PATH, room(null));
    // The room is linked to OTHER, and its channel recorded, right after this unlink first reads the room.
    const snapshot = db.snapshot.bind(db);
    let checked = false;
    vi.spyOn(db, "snapshot").mockImplementation((ref) => {
      const snap = snapshot(ref);
      if (ref.path === ROOM_PATH && !checked) {
        checked = true;
        db.seed(ROOM_PATH, room(OTHER));
        db.seed(SYNC_PATH, newer);
      }
      return snap;
    });

    await runWatchRoomCalendar(ROOM, room(writableCalendar), room(null), { enqueueSync });

    expect(google.stopped).toEqual([]);
    expect(db.read(SYNC_PATH)).toEqual(newer);
  });

  it("stops watching a deleted room's calendar, leaving its bookings to the room's cleanup", async () => {
    await change(room(null), room(writableCalendar));
    db.seed("offices/o1/bookings/g1", bookingDoc({ source: "google" }));
    await db.asFirestore().doc(ROOM_PATH).delete();

    await (watchRoomCalendar as unknown as (event: unknown) => Promise<void>)({
      params: ROOM,
      data: { before: { data: () => room(writableCalendar) }, after: { data: () => undefined } },
    });

    expect(google.stopped).toHaveLength(1);
    expect(db.read(SYNC_PATH)).toBeUndefined();
    expect(db.read("offices/o1/bookings/g1")).toBeDefined();
  });
});
