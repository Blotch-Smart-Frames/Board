import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from "firebase-functions/v2";
import { hashSecret } from "../oauth/store";
import { createFakeFirestore } from "../testing/fake-firestore";
import { createFakeGoogleCalendar, type FakeGoogleCalendar } from "../testing/fake-google-calendar";
import { CALENDAR_ID, googleDeps, HOUR, NOW, seedGoogleOffice } from "../testing/google-fixtures";
import { GOOGLE_CONNECTIONS } from "./oauth";
import type { CalendarSyncDoc } from "./sync";
import { CALENDAR_CHANNELS, renewWatch, startWatch, stopWatch } from "./watch";

const ROOM = { officeId: "o1", roomId: "r1" };
const DAY = 24 * HOUR;
const SYNC_PATH = "calendarSync/o1__r1";

let db: ReturnType<typeof createFakeFirestore>;
let google: FakeGoogleCalendar;
const deps = () => googleDeps(db, google);
const state = (): CalendarSyncDoc => db.read(SYNC_PATH) as CalendarSyncDoc;
const ms = (value: unknown) => (value as { toMillis(): number }).toMillis();

beforeEach(() => {
  vi.clearAllMocks();
  db = createFakeFirestore();
  google = createFakeGoogleCalendar(() => NOW);
  seedGoogleOffice(db);
  db.seed(SYNC_PATH, { ...ROOM, calendarId: CALENDAR_ID, channel: null, leaseUntil: 0, dirty: false });
});

describe("startWatch", () => {
  it("asks Google to post the calendar's changes to Board, and keeps only the token's hash", async () => {
    const channel = (await startWatch(deps(), ROOM, CALENDAR_ID))!;

    const [opened] = google.channels;
    expect(opened).toEqual({
      calendarId: CALENDAR_ID,
      id: channel.id,
      token: expect.stringMatching(/^[\w-]{43}$/),
      address: "https://board.test/api/google/calendar/notify",
    });
    expect(channel).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), resourceId: "resource-1", expiration: NOW + 7 * DAY });
    expect(state().channel).toEqual(channel);
    const stored = db.read(`${CALENDAR_CHANNELS}/${channel.id}`)!;
    expect(stored).toMatchObject({ ...ROOM, calendarId: CALENDAR_ID, resourceId: "resource-1", tokenHash: hashSecret(opened!.token) });
    expect(ms(stored["expiresAt"])).toBe(NOW + 8 * DAY);
  });

  it("closes the channel again if the room moved to another calendar or got another channel meanwhile", async () => {
    db.seed(SYNC_PATH, { ...ROOM, calendarId: "team@example.com", channel: null, leaseUntil: 0, dirty: false });
    await expect(startWatch(deps(), ROOM, CALENDAR_ID)).resolves.toBeNull();

    db.seed(SYNC_PATH, { ...ROOM, calendarId: CALENDAR_ID, channel: null, leaseUntil: 0, dirty: false });
    const current = (await startWatch(deps(), ROOM, CALENDAR_ID))!;
    await expect(startWatch(deps(), ROOM, CALENDAR_ID)).resolves.toBeNull();

    expect(state().channel).toEqual(current);
    expect(google.stopped.map(({ id }) => id)).toEqual([google.channels[0]!.id, google.channels[2]!.id]);
    expect(db.list(CALENDAR_CHANNELS)).toEqual([`${CALENDAR_CHANNELS}/${current.id}`]);
  });
});

describe("stopWatch", () => {
  it("closes the channel at Google and forgets it", async () => {
    const channel = (await startWatch(deps(), ROOM, CALENDAR_ID))!;
    await stopWatch(deps(), "o1", channel);
    expect(google.stopped).toEqual([{ id: channel.id, resourceId: "resource-1" }]);
    expect(db.list(CALENDAR_CHANNELS)).toEqual([]);
  });

  it("forgets a channel Google can't be asked to close", async () => {
    const channel = (await startWatch(deps(), ROOM, CALENDAR_ID))!;
    await db.asFirestore().doc(`${GOOGLE_CONNECTIONS}/o1`).delete();

    await stopWatch(deps(), "o1", channel);

    expect(google.stopped).toEqual([]);
    expect(db.list(CALENDAR_CHANNELS)).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith("Couldn't stop a calendar push channel", expect.objectContaining({ officeId: "o1" }));
  });
});

describe("renewWatch", () => {
  it("opens a channel for a room without one", async () => {
    await expect(renewWatch(deps(), state())).resolves.toBe(true);
    expect(state().channel?.id).toBe(google.channels[0]!.id);
  });

  it("leaves a channel with days to run, and replaces one about to lapse", async () => {
    await startWatch(deps(), ROOM, CALENDAR_ID);
    const first = state().channel!;
    await expect(renewWatch(deps(), state())).resolves.toBe(false);

    const later = { ...deps(), now: () => first.expiration - DAY };
    const stale = state();
    await expect(renewWatch(later, state())).resolves.toBe(true);
    // Another run renewing from the same state loses, and leaves the old channel to the first.
    await expect(renewWatch(later, stale)).resolves.toBe(false);

    expect(state().channel?.id).not.toBe(first.id);
    expect(google.stopped).toEqual([
      { id: first.id, resourceId: first.resourceId },
      { id: google.channels[2]!.id, resourceId: "resource-3" },
    ]);
    expect(db.list(CALENDAR_CHANNELS)).toEqual([`${CALENDAR_CHANNELS}/${state().channel!.id}`]);
  });
});
