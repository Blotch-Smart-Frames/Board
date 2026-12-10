import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("firebase-functions/v2/scheduler", () => ({
  onSchedule: (_opts: unknown, handler: unknown) => handler,
}));
vi.mock("../google/config", () => ({
  GOOGLE_OAUTH_CLIENT_SECRET: {},
  ROOMS_TOKEN_KEY: {},
}));
const resolved = vi.hoisted(() => ({ deps: undefined as unknown }));
vi.mock("../google/deps", () => ({ resolveGoogleDeps: () => resolved.deps }));
const enqueueTask = vi.hoisted(() => vi.fn());
vi.mock("firebase-admin/functions", () => ({
  getFunctions: () => ({ taskQueue: () => ({ enqueue: enqueueTask }) }),
}));

import { logger } from "firebase-functions/v2";
import { createFakeFirestore } from "../testing/fake-firestore";
import {
  createFakeGoogleCalendar,
  type FakeGoogleCalendar,
} from "../testing/fake-google-calendar";
import {
  CALENDAR_ID,
  googleDeps,
  HOUR,
  NOW,
  seedGoogleOffice,
} from "../testing/google-fixtures";
import {
  reconcileRoomCalendars,
  runReconcileRoomCalendars,
} from "./reconcile-room-calendars";

let db: ReturnType<typeof createFakeFirestore>;
let google: FakeGoogleCalendar;
const enqueueSync = vi.fn(async () => undefined);

function seedSync(officeId: string, roomId: string, expiration: number | null) {
  db.seed(`calendarSync/${officeId}__${roomId}`, {
    officeId,
    roomId,
    calendarId: CALENDAR_ID,
    channel:
      expiration === null
        ? null
        : { id: `ch-${roomId}`, resourceId: "res", expiration },
    leaseUntil: 0,
    dirty: false,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  enqueueTask.mockResolvedValue(undefined);
  db = createFakeFirestore();
  google = createFakeGoogleCalendar(() => NOW);
  resolved.deps = googleDeps(db, google);
  seedGoogleOffice(db);
  db.seed("offices/o2", {
    name: "Annex",
    timeZone: "UTC",
    google: { email: "x@example.com", status: "reauth_required" },
  });
});

describe("reconcileRoomCalendars", () => {
  it("renews channels about to lapse and queues a sync of every room whose account works", async () => {
    seedSync("o1", "r1", NOW + HOUR);
    seedSync("o1", "r2", NOW + 6 * 24 * HOUR);
    seedSync("o2", "r9", null);
    seedSync("gone", "r0", null);

    await runReconcileRoomCalendars({ enqueueSync });

    expect(google.channels).toHaveLength(1);
    expect(google.stopped).toEqual([{ id: "ch-r1", resourceId: "res" }]);
    expect(enqueueSync.mock.calls).toEqual([
      [{ officeId: "o1", roomId: "r1" }, NOW],
      [{ officeId: "o1", roomId: "r2" }, NOW],
    ]);
    expect(logger.info).toHaveBeenCalledWith("Room calendars reconciled", {
      rooms: 4,
      queued: 2,
      renewed: 1,
    });
  });

  it("still queues a sync of a room whose channel couldn't be renewed", async () => {
    seedSync("o1", "r1", null);
    google.failures.push({ match: "/events/watch", status: 403 });

    await (reconcileRoomCalendars as unknown as () => Promise<void>)();

    expect(logger.warn).toHaveBeenCalledWith(
      "Couldn't renew a room's calendar channel",
      { officeId: "o1", roomId: "r1", error: expect.anything() },
    );
    expect(enqueueTask).toHaveBeenCalledTimes(1);
  });
});
