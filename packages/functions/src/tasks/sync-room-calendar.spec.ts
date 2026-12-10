import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request } from "firebase-functions/v2/tasks";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("firebase-functions/v2/tasks", () => ({
  onTaskDispatched: (_opts: unknown, handler: unknown) => handler,
}));
vi.mock("../google/config", () => ({ GOOGLE_OAUTH_CLIENT_SECRET: {}, ROOMS_TOKEN_KEY: {} }));
const resolved = vi.hoisted(() => ({ deps: undefined as unknown }));
vi.mock("../google/deps", () => ({ resolveGoogleDeps: () => resolved.deps }));
const enqueueSync = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../rooms/room-task-queue", () => ({ createEnqueueSync: () => enqueueSync }));

import { logger } from "firebase-functions/v2";
import { GoogleApiError } from "../google/calendar-client";
import { GOOGLE_CONNECTIONS } from "../google/oauth";
import { RoomsError } from "../rooms/errors";
import type { RoomRef } from "../rooms/room-task-queue";
import { createFakeFirestore } from "../testing/fake-firestore";
import { createFakeGoogleCalendar, type FakeGoogleCalendar } from "../testing/fake-google-calendar";
import { CALENDAR_ID, googleDeps, HOUR, NOW, seedGoogleOffice } from "../testing/google-fixtures";
import { runSyncRoomCalendar, syncRoomCalendar, worthRetrying } from "./sync-room-calendar";

const ROOM = { officeId: "o1", roomId: "r1" };
const task = { data: ROOM } as Request<RoomRef>;

let db: ReturnType<typeof createFakeFirestore>;
let google: FakeGoogleCalendar;

beforeEach(() => {
  vi.clearAllMocks();
  db = createFakeFirestore();
  google = createFakeGoogleCalendar(() => NOW);
  resolved.deps = googleDeps(db, google);
  seedGoogleOffice(db);
  db.seed("calendarSync/o1__r1", { ...ROOM, calendarId: CALENDAR_ID, channel: null, leaseUntil: 0, dirty: false });
});

describe("worthRetrying", () => {
  it("retries what time can fix, and nothing else", () => {
    expect(worthRetrying(new Error("socket hang up"))).toBe(true);
    expect(worthRetrying(new GoogleApiError(503, undefined))).toBe(true);
    expect(worthRetrying(new GoogleApiError(429, undefined))).toBe(true);
    expect(worthRetrying(new GoogleApiError(403, "userRateLimitExceeded"))).toBe(true);
    expect(worthRetrying(new GoogleApiError(403, "forbidden"))).toBe(false);
    expect(worthRetrying(new GoogleApiError(404, undefined))).toBe(false);
    expect(worthRetrying(new RoomsError("failed-precondition", "Connect again."))).toBe(false);
  });
});

describe("syncRoomCalendar", () => {
  it("syncs the room, and logs what changed", async () => {
    google.addEvent(CALENDAR_ID, {
      id: "standup",
      start: { dateTime: new Date(NOW + HOUR).toISOString() },
      end: { dateTime: new Date(NOW + 2 * HOUR).toISOString() },
    });

    await (syncRoomCalendar as unknown as (request: Request<RoomRef>) => Promise<void>)(task);

    expect(logger.info).toHaveBeenCalledWith("Room calendar synced", expect.objectContaining({ ...ROOM, created: 1 }));
    vi.mocked(logger.info).mockClear();
    await runSyncRoomCalendar(task);
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("queues another sync when changes kept coming in until its last round", async () => {
    const fetch = vi.fn(async (input: string | URL | globalThis.Request, init?: RequestInit) => {
      if (String(input).includes("/events?")) await db.asFirestore().doc("calendarSync/o1__r1").update({ dirty: true });
      return google.fetch(input, init);
    });
    resolved.deps = { ...googleDeps(db, google), fetch: fetch as typeof globalThis.fetch };

    await runSyncRoomCalendar(task);

    expect(enqueueSync).toHaveBeenCalledExactlyOnceWith(ROOM, NOW);
    enqueueSync.mockClear();
    resolved.deps = googleDeps(db, google);
    await runSyncRoomCalendar(task);
    expect(enqueueSync).not.toHaveBeenCalled();

    // Another sync holds the room, and goes round again itself.
    await db.asFirestore().doc("calendarSync/o1__r1").update({ leaseUntil: NOW + HOUR });
    await runSyncRoomCalendar(task);
    expect(enqueueSync).not.toHaveBeenCalled();
  });

  it("throws what's worth retrying, so the task runs again", async () => {
    google.failures.push({ match: "/events", status: 503 });
    await expect(runSyncRoomCalendar(task)).rejects.toThrow("(503)");
  });

  it("logs and drops what retrying can't fix", async () => {
    await db.asFirestore().doc(`${GOOGLE_CONNECTIONS}/o1`).delete();
    await expect(runSyncRoomCalendar(task)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith("Couldn't sync a room's calendar", expect.objectContaining(ROOM));
  });
});
