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
const OTHER: RoomCalendarLink = { id: "team@example.com", name: "Team", access: "reader" };
const room = (calendar: RoomCalendarLink | null) => ({ name: "Boardroom", calendar }) as RoomDoc;

let db: ReturnType<typeof createFakeFirestore>;
let google: FakeGoogleCalendar;
const enqueueSync = vi.fn(async () => undefined);
const change = (before: RoomDoc | undefined, after: RoomDoc | undefined) =>
  runWatchRoomCalendar(ROOM, before, after, { enqueueSync });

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
    expect(logger.info).toHaveBeenCalledWith("Room calendar linked", { ...ROOM, removed: 0 });
  });

  it("still syncs when Google won't open a channel", async () => {
    await db.asFirestore().doc(`${GOOGLE_CONNECTIONS}/o1`).delete();
    await runWatchRoomCalendar(ROOM, undefined, room(writableCalendar));
    expect(logger.warn).toHaveBeenCalledWith("Couldn't watch a room's calendar for changes", expect.objectContaining(ROOM));
    expect(db.read(SYNC_PATH)?.["channel"]).toBeNull();
    expect(enqueueTask).toHaveBeenCalledWith(ROOM, expect.objectContaining({ id: expect.stringMatching(/^sync-/) }));
  });

  it("swaps the channel and meetings when the room moves to another calendar", async () => {
    await change(room(null), room(writableCalendar));
    const first = google.channels[0]!.id;
    db.seed("offices/o1/bookings/g1", bookingDoc({ source: "google", google: { calendarId: CALENDAR_ID, eventId: "e" } }));

    await change(room(writableCalendar), room(OTHER));

    expect(google.stopped).toEqual([{ id: first, resourceId: "resource-1" }]);
    expect(db.read("offices/o1/bookings/g1")).toBeUndefined();
    expect(db.read(SYNC_PATH)).toMatchObject({ calendarId: OTHER.id, channel: { resourceId: "resource-2" } });
    expect(db.list(CALENDAR_CHANNELS)).toEqual([`${CALENDAR_CHANNELS}/${google.channels[1]!.id}`]);
    expect(logger.info).toHaveBeenLastCalledWith("Room calendar linked", { ...ROOM, removed: 1 });
  });

  it("stops watching an unlinked calendar and takes its meetings off the room", async () => {
    await change(room(null), room(writableCalendar));
    db.seed("offices/o1/bookings/g1", bookingDoc({ source: "google", start: NOW + HOUR }));

    await change(room(writableCalendar), room(null));

    expect(google.stopped).toHaveLength(1);
    expect(db.read(SYNC_PATH)).toBeUndefined();
    expect(db.read("offices/o1/bookings/g1")).toBeUndefined();
    expect(logger.info).toHaveBeenLastCalledWith("Room calendar unlinked", { ...ROOM, removed: 1 });

    await change(room(OTHER), room(null));
    expect(logger.info).toHaveBeenLastCalledWith("Room calendar unlinked", { ...ROOM, removed: 0 });
  });

  it("stops watching a deleted room's calendar, leaving its bookings to the room's cleanup", async () => {
    await change(room(null), room(writableCalendar));
    db.seed("offices/o1/bookings/g1", bookingDoc({ source: "google" }));

    await (watchRoomCalendar as unknown as (event: unknown) => Promise<void>)({
      params: ROOM,
      data: { before: { data: () => room(writableCalendar) }, after: { data: () => undefined } },
    });

    expect(google.stopped).toHaveLength(1);
    expect(db.read(SYNC_PATH)).toBeUndefined();
    expect(db.read("offices/o1/bookings/g1")).toBeDefined();
  });
});
