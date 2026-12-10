import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from "firebase-functions/v2";
import type { CalendarEvent } from "./calendar-client";
import { createFakeFirestore } from "../testing/fake-firestore";
import { createFakeGoogleCalendar, type FakeGoogleCalendar } from "../testing/fake-google-calendar";
import {
  bookingDoc,
  CALENDAR_ID,
  googleDeps,
  HOUR,
  MINUTE,
  NOW,
  seedGoogleOffice,
  writableCalendar,
} from "../testing/google-fixtures";
import { boardEventId } from "./mirror";
import {
  commitWrites,
  eventPieces,
  eventSpan,
  isBusy,
  removeGoogleBookings,
  runCalendarSync,
  SYNC_AHEAD_MS,
  type SyncCounts,
} from "./sync";

const ROOM = { officeId: "o1", roomId: "r1" };
const DAY = 24 * HOUR;
const SYNC_PATH = "calendarSync/o1__r1";

let db: ReturnType<typeof createFakeFirestore>;
let google: FakeGoogleCalendar;

const iso = (ms: number) => new Date(ms).toISOString();
const ms = (value: unknown) => (value as { toMillis(): number }).toMillis();
const timed = (id: string, start: number, end: number, fields: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id,
  summary: `Meeting ${id}`,
  start: { dateTime: iso(start) },
  end: { dateTime: iso(end) },
  organizer: { email: "grace@example.com", displayName: "Grace" },
  ...fields,
});

type Stored = Record<string, unknown> & { id: string };
const bookings = (): Stored[] =>
  db.list("offices/o1/bookings").map((path) => ({ id: path.split("/").at(-1)!, ...db.read(path)! }));
/** The `google` bookings made from an event, in order. */
const fromEvent = (eventId: string) =>
  bookings()
    .filter((b) => b["source"] === "google" && (b["google"] as { eventId: string }).eventId === eventId)
    .sort((a, b) => ms(a["start"]) - ms(b["start"]));
const booking = (id: string) => db.read(`offices/o1/bookings/${id}`)!;
const sync = () => runCalendarSync(googleDeps(db, google, Date.now), ROOM);
const counts = (fields: Partial<SyncCounts>): SyncCounts => ({
  created: 0,
  updated: 0,
  closed: 0,
  inserted: 0,
  patched: 0,
  deleted: 0,
  failed: 0,
  ...fields,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  db = createFakeFirestore();
  google = createFakeGoogleCalendar(Date.now);
  seedGoogleOffice(db);
  db.seed(SYNC_PATH, { ...ROOM, calendarId: CALENDAR_ID, channel: null, leaseUntil: 0, dirty: false });
});

afterEach(() => vi.useRealTimers());

describe("event helpers", () => {
  it("reads timed and all-day events, all-day ones in the office's time zone", () => {
    expect(eventSpan(timed("a", NOW, NOW + HOUR), "Europe/London")).toEqual({ start: NOW, end: NOW + HOUR });
    expect(eventSpan({ id: "a", start: { date: "2026-10-13" }, end: { date: "2026-10-14" } }, "Europe/London")).toEqual({
      start: Date.UTC(2026, 9, 12, 23),
      end: Date.UTC(2026, 9, 13, 23),
    });
  });

  it("rejects times that make no sense", () => {
    expect(eventSpan({ id: "a", start: { date: "13/10/2026" }, end: { date: "2026-10-14" } }, "UTC")).toBeNull();
    expect(eventSpan({ id: "a", end: { dateTime: iso(NOW) } }, "UTC")).toBeNull();
    expect(eventSpan(timed("a", NOW, NOW), "UTC")).toBeNull();
  });

  it("counts an event as taking the room unless it's cancelled, free, or declined by the room", () => {
    expect(isBusy(timed("a", 0, 1, { attendees: [{ email: "x", responseStatus: "declined" }] }))).toBe(true);
    expect(isBusy(timed("a", 0, 1, { status: "cancelled" }))).toBe(false);
    expect(isBusy(timed("a", 0, 1, { transparency: "transparent" }))).toBe(false);
    expect(isBusy(timed("a", 0, 1, { attendees: [{ self: true, responseStatus: "declined" }] }))).toBe(false);
  });

  it("cuts long events into booking-length pieces inside the window", () => {
    const window = { timeMin: NOW, timeMax: NOW + DAY };
    const pieces = eventPieces(CALENDAR_ID, "long", { start: NOW - DAY, end: NOW + 3 * DAY }, window);
    expect(pieces.map(({ start, end }) => [start - NOW, end - NOW])).toEqual([
      [0, 12 * HOUR],
      [12 * HOUR, DAY],
    ]);
    expect(pieces[0]!.id).toMatch(/^g_[0-9a-f]{40}_2$/);
    expect(pieces[1]!.id).toBe(pieces[0]!.id.replace(/_2$/, "_3"));
  });
});

describe("runCalendarSync", () => {
  it("skips rooms that aren't linked to this calendar, or whose account can't be used", async () => {
    await expect(runCalendarSync(googleDeps(db, google), { officeId: "o1", roomId: "r2" })).resolves.toEqual({
      outcome: "skipped",
    });
    for (const setUp of [
      () => seedGoogleOffice(db, { calendar: null }),
      () => seedGoogleOffice(db, { calendar: { ...writableCalendar, id: "other@example.com" } }),
      () => seedGoogleOffice(db, { status: "reauth_required" }),
    ]) {
      setUp();
      await expect(sync()).resolves.toEqual({ outcome: "skipped" });
      expect(db.read(SYNC_PATH)?.["leaseUntil"]).toBe(0);
    }
    await db.asFirestore().doc("offices/o1/rooms/r1").delete();
    await expect(sync()).resolves.toEqual({ outcome: "skipped" });
    expect(google.fetch).not.toHaveBeenCalled();
  });

  it("books the room for each busy event, and refreshes its displays", async () => {
    google.addEvent(CALENDAR_ID, timed("standup", NOW + HOUR, NOW + 2 * HOUR));
    google.addEvent(CALENDAR_ID, timed("free", NOW + HOUR, NOW + 2 * HOUR, { transparency: "transparent" }));
    google.addEvent(CALENDAR_ID, timed("next-year", NOW + SYNC_AHEAD_MS + HOUR, NOW + SYNC_AHEAD_MS + 2 * HOUR));

    await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ created: 1 }) });

    expect(fromEvent("standup")).toEqual([
      {
        id: expect.stringMatching(/^g_[0-9a-f]{40}_0$/),
        roomId: "r1",
        title: "Meeting standup",
        organizer: { uid: null, name: "Grace", email: "grace@example.com" },
        start: expect.anything(),
        end: expect.anything(),
        status: "confirmed",
        source: "google",
        checkInDeadline: null,
        checkedInAt: null,
        endedAt: null,
        google: { calendarId: CALENDAR_ID, eventId: "standup" },
        createdBy: "google",
        createdAt: expect.anything(),
        updatedAt: expect.anything(),
      },
    ]);
    expect(bookings()).toHaveLength(1);
    expect(db.read("offices/o1/rooms/r1")?.["bookingSeq"]).toBe(1);
    expect(db.read(SYNC_PATH)?.["leaseUntil"]).toBe(0);

    await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({}) });
    expect(db.read("offices/o1/rooms/r1")?.["bookingSeq"]).toBe(1);
  });

  it("keeps private titles private, and names organizers as best it can", async () => {
    google.addEvent(CALENDAR_ID, timed("private", NOW + HOUR, NOW + 2 * HOUR, { visibility: "private" }));
    google.addEvent(CALENDAR_ID, timed("secret", NOW + HOUR, NOW + 2 * HOUR, { visibility: "confidential" }));
    google.addEvent(CALENDAR_ID, { ...timed("by-email", NOW, NOW + HOUR, { summary: undefined }), organizer: { email: "lin@example.com" } });
    google.addEvent(CALENDAR_ID, { ...timed("nobody", NOW, NOW + HOUR), organizer: undefined });

    await sync();

    expect(fromEvent("private")[0]?.["title"]).toBe("");
    expect(fromEvent("secret")[0]?.["title"]).toBe("");
    expect(fromEvent("by-email")[0]).toMatchObject({ title: "", organizer: { name: "lin@example.com", email: "lin@example.com" } });
    expect(fromEvent("nobody")[0]?.["organizer"]).toEqual({ uid: null, name: "Google Calendar", email: null });
  });

  it("splits all-day events, so lookups a booking long find them", async () => {
    google.addEvent(CALENDAR_ID, { id: "offsite", summary: "Offsite", start: { date: "2026-10-14" }, end: { date: "2026-10-15" } });

    await sync();

    expect(fromEvent("offsite").map((b) => [iso(ms(b["start"])), iso(ms(b["end"]))])).toEqual([
      ["2026-10-13T23:00:00.000Z", "2026-10-14T11:00:00.000Z"],
      ["2026-10-14T11:00:00.000Z", "2026-10-14T23:00:00.000Z"],
    ]);
  });

  it("asks for check-in when the room does, but not on long or already running meetings", async () => {
    seedGoogleOffice(db, { checkIn: true });
    google.addEvent(CALENDAR_ID, timed("soon", NOW + HOUR, NOW + 2 * HOUR));
    google.addEvent(CALENDAR_ID, timed("running", NOW - 30 * MINUTE, NOW + HOUR));
    // Its deadline, ten minutes in, is still to come, but people may well be in the room.
    google.addEvent(CALENDAR_ID, timed("just-started", NOW - 5 * MINUTE, NOW + HOUR));
    google.addEvent(CALENDAR_ID, timed("day-long", NOW + HOUR, NOW + 14 * HOUR));

    await sync();

    expect(ms(fromEvent("soon")[0]?.["checkInDeadline"])).toBe(NOW + 70 * MINUTE);
    expect(fromEvent("running")[0]?.["checkInDeadline"]).toBeNull();
    expect(fromEvent("just-started")[0]?.["checkInDeadline"]).toBeNull();
    expect(fromEvent("day-long").map((b) => b["checkInDeadline"])).toEqual([null, null]);
  });

  it("follows events as they change", async () => {
    seedGoogleOffice(db, { checkIn: true });
    google.addEvent(CALENDAR_ID, timed("standup", NOW + HOUR, NOW + 2 * HOUR));
    google.addEvent(CALENDAR_ID, timed("checked-in", NOW - 5 * MINUTE, NOW + HOUR));
    await sync();
    await db.asFirestore().doc(`offices/o1/bookings/${fromEvent("checked-in")[0]!.id}`).update({ checkedInAt: 1 });

    google.addEvent(CALENDAR_ID, {
      ...timed("standup", NOW + 3 * HOUR, NOW + 4 * HOUR, { summary: "Standup (moved)" }),
      organizer: { email: "grace@example.com", displayName: "Grace Hopper" },
    });
    google.addEvent(CALENDAR_ID, timed("checked-in", NOW - 5 * MINUTE, NOW + 2 * HOUR));
    await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ updated: 2 }) });

    expect(fromEvent("standup")[0]).toMatchObject({ title: "Standup (moved)", organizer: { name: "Grace Hopper" } });
    expect(ms(fromEvent("standup")[0]?.["start"])).toBe(NOW + 3 * HOUR);
    expect(ms(fromEvent("standup")[0]?.["checkInDeadline"])).toBe(NOW + 3 * HOUR + 10 * MINUTE);
    expect(ms(fromEvent("checked-in")[0]?.["end"])).toBe(NOW + 2 * HOUR);
    expect(fromEvent("checked-in")[0]?.["checkedInAt"]).toBe(1);
  });

  it("closes Google bookings whose event is gone or no longer takes the room", async () => {
    google.addEvent(CALENDAR_ID, timed("later", NOW + HOUR, NOW + 2 * HOUR));
    google.addEvent(CALENDAR_ID, timed("now", NOW - HOUR, NOW + HOUR));
    google.addEvent(CALENDAR_ID, timed("declined", NOW + HOUR, NOW + 2 * HOUR));
    google.addEvent(CALENDAR_ID, timed("earlier", NOW - 3 * HOUR, NOW - 2 * HOUR));
    await sync();

    for (const id of ["later", "now", "earlier"]) google.event(CALENDAR_ID, id)!.status = "cancelled";
    google.addEvent(CALENDAR_ID, timed("declined", NOW + HOUR, NOW + 2 * HOUR, {
      attendees: [{ email: CALENDAR_ID, self: true, resource: true, responseStatus: "declined" }],
    }));
    await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ closed: 3 }) });

    expect(fromEvent("later")[0]).toMatchObject({ status: "cancelled", checkInDeadline: null });
    expect(ms(fromEvent("later")[0]?.["endedAt"])).toBe(NOW);
    expect(fromEvent("declined")[0]?.["status"]).toBe("cancelled");
    expect(fromEvent("now")[0]?.["status"]).toBe("ended");
    expect(ms(fromEvent("now")[0]?.["end"])).toBe(NOW);
    expect(fromEvent("earlier")[0]?.["status"]).toBe("confirmed");

    await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({}) });
  });

  it("brings a closed meeting back when its event returns", async () => {
    google.addEvent(CALENDAR_ID, timed("standup", NOW + HOUR, NOW + 2 * HOUR));
    await sync();
    google.event(CALENDAR_ID, "standup")!.status = "cancelled";
    await sync();

    google.addEvent(CALENDAR_ID, timed("standup", NOW + HOUR, NOW + 2 * HOUR));
    await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ updated: 1 }) });
    expect(fromEvent("standup")[0]).toMatchObject({ status: "confirmed", endedAt: null, checkedInAt: null });
  });

  it("brings back a meeting under way that it ended, when its event takes the room again", async () => {
    seedGoogleOffice(db, { checkIn: true });
    google.addEvent(CALENDAR_ID, timed("standup", NOW - 15 * MINUTE, NOW + HOUR));
    await sync();
    google.addEvent(CALENDAR_ID, timed("standup", NOW - 15 * MINUTE, NOW + HOUR, { transparency: "transparent" }));
    await sync();
    const id = fromEvent("standup")[0]!.id;
    expect(booking(id)["status"]).toBe("ended");

    vi.setSystemTime(NOW + 5 * MINUTE);
    google.addEvent(CALENDAR_ID, timed("standup", NOW - 15 * MINUTE, NOW + HOUR));
    await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ updated: 1 }) });
    expect(booking(id)).toMatchObject({ status: "confirmed", endedAt: null, checkInDeadline: null });
    expect(ms(booking(id)["end"])).toBe(NOW + HOUR);
    expect(booking(id)["google"]).toEqual({ calendarId: CALENDAR_ID, eventId: "standup" });
  });

  it("keeps a release or early end made in Board, unless the meeting moves", async () => {
    google.addEvent(CALENDAR_ID, timed("standup", NOW - 30 * MINUTE, NOW + HOUR));
    await sync();
    const id = fromEvent("standup")[0]!.id;
    await db.asFirestore().doc(`offices/o1/bookings/${id}`).update({ status: "released", endedAt: NOW });

    await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({}) });
    google.addEvent(CALENDAR_ID, timed("standup", NOW - 30 * MINUTE, NOW + 2 * HOUR, { summary: "Renamed" }));
    await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ updated: 1 }) });
    expect(booking(id)).toMatchObject({ status: "released", title: "Renamed" });
    expect(ms(booking(id)["end"])).toBe(NOW + HOUR);

    google.addEvent(CALENDAR_ID, timed("standup", NOW + HOUR, NOW + 2 * HOUR, { summary: "Renamed" }));
    await sync();
    expect(booking(id)).toMatchObject({ status: "confirmed", endedAt: null });
    expect(ms(booking(id)["start"])).toBe(NOW + HOUR);
  });

  describe("Board's own bookings", () => {
    const EVENT_ID = boardEventId("b1");
    const link = { calendarId: CALENDAR_ID, eventId: EVENT_ID };
    /** Booking b1, already in Google, last changed an hour ago in Board. */
    function seedLinked(fields: Parameters<typeof bookingDoc>[0] = {}) {
      const doc = bookingDoc({ google: link, ...fields });
      db.seed("offices/o1/bookings/b1", doc);
      vi.setSystemTime(NOW - 2 * HOUR);
      google.addEvent(CALENDAR_ID, timed(EVENT_ID, ms(doc.start), ms(doc.end), {
        summary: doc.title || "Booked in Board",
        extendedProperties: { private: { boardBookingId: "b1" } },
      }));
      vi.setSystemTime(NOW);
    }

    it("adds the ones Google doesn't have yet, when Board can write there", async () => {
      db.seed("offices/o1/bookings/b1", bookingDoc());
      db.seed("offices/o1/bookings/over", bookingDoc({ start: NOW - 2 * HOUR, end: NOW - HOUR }));
      db.seed("offices/o1/bookings/off", bookingDoc({ status: "cancelled" }));

      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ inserted: 1 }) });
      expect(booking("b1")["google"]).toEqual(link);
      expect(google.writes()).toEqual([`POST /calendars/${CALENDAR_ID}/events`]);

      db.seed("offices/o1/bookings/b2", bookingDoc());
      seedGoogleOffice(db, { calendar: { ...writableCalendar, access: "reader" } });
      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({}) });
    });

    it("follows a meeting moved or renamed in Google", async () => {
      seedGoogleOffice(db, { checkIn: true });
      seedLinked();
      google.addEvent(CALENDAR_ID, timed(EVENT_ID, NOW + 3 * HOUR, NOW + 4 * HOUR, { summary: "Booked in Board" }));

      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ updated: 1 }) });

      expect(booking("b1")).toMatchObject({ title: "", status: "confirmed", google: { ...link, syncedAt: NOW } });
      expect(ms(booking("b1")["start"])).toBe(NOW + 3 * HOUR);
      expect(ms(booking("b1")["checkInDeadline"])).toBe(NOW + 3 * HOUR + 10 * MINUTE);
      expect(google.writes()).toEqual([]);
    });

    it("keeps a private event's title out of Board, and leaves it alone in Google", async () => {
      seedLinked();
      const secret = { summary: "Secret", visibility: "private" } as const;
      google.addEvent(CALENDAR_ID, timed(EVENT_ID, NOW + HOUR, NOW + 2 * HOUR, secret));
      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({}) });
      expect(booking("b1")["title"]).toBe("Planning");

      google.addEvent(CALENDAR_ID, timed(EVENT_ID, NOW + 3 * HOUR, NOW + 4 * HOUR, { ...secret, visibility: "confidential" }));
      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ updated: 1 }) });
      expect(booking("b1")["title"]).toBe("Planning");
      expect(ms(booking("b1")["start"])).toBe(NOW + 3 * HOUR);

      // Board's change is the later one: Google gets its times, and keeps its title.
      const later = bookingDoc({ end: NOW + 5 * HOUR, updatedAt: NOW + MINUTE });
      db.seed("offices/o1/bookings/b1", { ...booking("b1"), end: later.end, updatedAt: later.updatedAt });
      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ patched: 1 }) });
      expect(google.event(CALENDAR_ID, EVENT_ID)).toMatchObject({ summary: "Secret", end: { dateTime: iso(NOW + 5 * HOUR) } });
    });

    it("keeps the check-in of a meeting renamed in Google", async () => {
      seedLinked({ checkedInAt: bookingDoc().start });
      google.addEvent(CALENDAR_ID, timed(EVENT_ID, NOW + HOUR, NOW + 2 * HOUR, { summary: "Retro" }));

      await sync();
      expect(booking("b1")).toMatchObject({ title: "Retro", checkInDeadline: null });
      expect(booking("b1")["checkedInAt"]).not.toBeNull();
    });

    it("doesn't undo a change made in Board while it synced, but goes round again to settle it", async () => {
      seedLinked();
      google.addEvent(CALENDAR_ID, timed(EVENT_ID, NOW + 3 * HOUR, NOW + 4 * HOUR, { summary: "Planning" }));
      const extended = bookingDoc({ end: NOW + 3 * HOUR, updatedAt: NOW + MINUTE });
      let first = true;
      const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        if (first && String(input).includes("/events?")) {
          first = false;
          // The sync has read the booking; then its organizer extends it.
          await new Promise((resolve) => setTimeout(resolve, 0));
          await db.asFirestore().doc("offices/o1/bookings/b1").update({ end: extended.end, updatedAt: extended.updatedAt });
        }
        return google.fetch(input, init);
      });

      const result = await runCalendarSync({ ...googleDeps(db, google), fetch: fetch as typeof globalThis.fetch }, ROOM);

      expect(result).toEqual({ outcome: "synced", counts: counts({ patched: 1 }) });
      expect(ms(booking("b1")["start"])).toBe(NOW + HOUR);
      expect(ms(booking("b1")["end"])).toBe(NOW + 3 * HOUR);
      expect(google.event(CALENDAR_ID, EVENT_ID)).toMatchObject({
        start: { dateTime: iso(NOW + HOUR) },
        end: { dateTime: iso(NOW + 3 * HOUR) },
      });
    });

    it("sends Google a change it missed, when Board's is the later one", async () => {
      seedLinked();
      db.seed("offices/o1/bookings/b1", bookingDoc({ google: link, end: NOW + 3 * HOUR, updatedAt: NOW - HOUR }));

      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ patched: 1 }) });
      expect(google.event(CALENDAR_ID, EVENT_ID)).toMatchObject({
        summary: "Planning",
        end: { dateTime: iso(NOW + 3 * HOUR) },
      });
    });

    it("puts back a title cleared in Google when it can't tell which change came last", async () => {
      seedLinked();
      const event = google.event(CALENDAR_ID, EVENT_ID)!;
      delete event.summary;
      delete event.updated;

      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ patched: 1 }) });
      expect(google.event(CALENDAR_ID, EVENT_ID)?.summary).toBe("Planning");
    });

    it("keeps Board's times when Google stretches a meeting past a booking's longest", async () => {
      seedLinked();
      google.addEvent(CALENDAR_ID, timed(EVENT_ID, NOW + HOUR, NOW + 14 * HOUR, { summary: "Planning" }));

      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ patched: 1 }) });
      expect(google.event(CALENDAR_ID, EVENT_ID)?.end).toEqual({ dateTime: iso(NOW + 2 * HOUR) });
    });

    it("finishes off changes Board made that Google missed", async () => {
      seedLinked({ status: "cancelled" });
      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ deleted: 1 }) });
      expect(google.event(CALENDAR_ID, EVENT_ID)?.status).toBe("cancelled");

      seedLinked({ status: "ended", start: NOW - HOUR, end: NOW - 30 * MINUTE });
      google.addEvent(CALENDAR_ID, timed(EVENT_ID, NOW - HOUR, NOW + HOUR, { summary: "Planning" }));
      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ patched: 1 }) });
      expect(google.event(CALENDAR_ID, EVENT_ID)?.end).toEqual({ dateTime: iso(NOW - 30 * MINUTE) });
      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({}) });
    });

    it("closes a meeting whose event was deleted in Google", async () => {
      seedLinked();
      await google.fetch(`https://www.googleapis.com/calendar/v3/calendars/${CALENDAR_ID}/events/${EVENT_ID}`, {
        method: "DELETE",
      });

      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ closed: 1 }) });
      expect(booking("b1")).toMatchObject({ status: "cancelled", google: { ...link, syncedAt: NOW } });

      seedLinked({ start: NOW - HOUR, end: NOW + HOUR });
      google.event(CALENDAR_ID, EVENT_ID)!.status = "cancelled";
      google.failures.push({ match: `events/${EVENT_ID}`, status: 404 });
      await sync();
      expect(booking("b1")["status"]).toBe("ended");
    });

    it("follows a meeting moved in Google out of the window, or in from beyond it", async () => {
      seedLinked();
      google.addEvent(CALENDAR_ID, timed(EVENT_ID, NOW + 40 * DAY, NOW + 40 * DAY + HOUR, { summary: "Planning" }));
      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ updated: 1 }) });
      expect(ms(booking("b1")["start"])).toBe(NOW + 40 * DAY);

      vi.setSystemTime(NOW + MINUTE);
      google.addEvent(CALENDAR_ID, timed(EVENT_ID, NOW + 2 * HOUR, NOW + 3 * HOUR, {
        summary: "Planning",
        extendedProperties: { private: { boardBookingId: "b1" } },
      }));
      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ updated: 1 }) });
      expect(ms(booking("b1")["start"])).toBe(NOW + 2 * HOUR);
      expect(bookings()).toHaveLength(1);
    });

    it("treats Board events that aren't this office's own as Google meetings", async () => {
      google.addEvent(CALENDAR_ID, timed("elsewhere", NOW + HOUR, NOW + 2 * HOUR, {
        extendedProperties: { private: { boardBookingId: "missing1" } },
      }));
      google.addEvent(CALENDAR_ID, timed("odd", NOW + HOUR, NOW + 2 * HOUR, {
        extendedProperties: { private: { boardBookingId: "../../x" } },
      }));
      db.seed("offices/o1/bookings/otherOffice", bookingDoc({ google: { calendarId: "x", eventId: "y" } }));
      google.addEvent(CALENDAR_ID, timed("mismatch", NOW + HOUR, NOW + 2 * HOUR, {
        extendedProperties: { private: { boardBookingId: "otherOffice" } },
      }));

      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({ created: 3 }) });
    });

    it("leaves bookings linked to a calendar the room no longer uses", async () => {
      db.seed("offices/o1/bookings/b1", bookingDoc({ google: { calendarId: "old@example.com", eventId: "e1" } }));
      await expect(sync()).resolves.toEqual({ outcome: "synced", counts: counts({}) });
      expect(google.writes()).toEqual([]);
    });
  });

  it("carries on past changes Google refuses, for the next sync to try again", async () => {
    db.seed("offices/o1/bookings/b1", bookingDoc());
    db.seed("offices/o1/bookings/b2", bookingDoc({ start: NOW + 3 * HOUR, end: NOW + 4 * HOUR }));
    google.addEvent(CALENDAR_ID, timed("standup", NOW + HOUR, NOW + 2 * HOUR));
    let refused = false;
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (!refused && init?.method === "POST" && String(input).endsWith("/events")) {
        refused = true;
        return new Response(JSON.stringify({ error: { errors: [{ reason: "forbidden" }] } }), { status: 403 });
      }
      return google.fetch(input, init);
    });

    const result = await runCalendarSync({ ...googleDeps(db, google), fetch: fetch as typeof globalThis.fetch }, ROOM);

    expect(result).toEqual({ outcome: "synced", counts: counts({ created: 1, inserted: 1, failed: 1 }) });
    expect(logger.warn).toHaveBeenCalledWith("Google refused a change to a room's calendar", expect.objectContaining(ROOM));
    expect(fromEvent("standup")).toHaveLength(1);
  });

  describe("one sync at a time", () => {
    it("marks a room another sync holds, so that one goes round again", async () => {
      db.seed(SYNC_PATH, { ...db.read(SYNC_PATH), leaseUntil: NOW + MINUTE });
      await expect(sync()).resolves.toEqual({ outcome: "busy" });
      expect(db.read(SYNC_PATH)).toMatchObject({ dirty: true, leaseUntil: NOW + MINUTE });
      expect(google.fetch).not.toHaveBeenCalled();

      vi.setSystemTime(NOW + 2 * MINUTE);
      await expect(sync()).resolves.toMatchObject({ outcome: "synced" });
    });

    it("goes round again for changes that came in while it ran, a few times at most", async () => {
      const lists = () => google.calls.filter(({ method, path }) => method === "GET" && path.endsWith("/events")).length;
      const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes("/events?")) {
          await db.asFirestore().doc(SYNC_PATH).update({ dirty: true });
          if (lists() === 0) google.addEvent(CALENDAR_ID, timed("standup", NOW + HOUR, NOW + 2 * HOUR));
        }
        return google.fetch(input, init);
      });

      const result = await runCalendarSync({ ...googleDeps(db, google), fetch: fetch as typeof globalThis.fetch }, ROOM);

      // Changes still came in during the last round: it says so, for another sync to follow.
      expect(result).toEqual({ outcome: "synced", counts: counts({ created: 1 }), more: true });
      expect(lists()).toBe(3);
      expect(db.read(SYNC_PATH)).toMatchObject({ leaseUntil: 0, dirty: true });
    });

    it("lets go of the room when a sync fails", async () => {
      google.failures.push({ match: "/events", status: 503 });
      await expect(sync()).rejects.toThrow("(503)");
      expect(db.read(SYNC_PATH)?.["leaseUntil"]).toBe(0);
    });

    it("doesn't book a room, or write to its old calendar, once it's unlinked mid-sync", async () => {
      google.addEvent(CALENDAR_ID, timed("standup", NOW + HOUR, NOW + 2 * HOUR));
      db.seed("offices/o1/bookings/b1", bookingDoc());
      const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes("/events?")) await db.asFirestore().doc("offices/o1/rooms/r1").update({ calendar: null });
        return google.fetch(input, init);
      });

      const result = await runCalendarSync({ ...googleDeps(db, google), fetch: fetch as typeof globalThis.fetch }, ROOM);

      expect(result).toEqual({ outcome: "skipped" });
      expect(fromEvent("standup")).toEqual([]);
      expect(google.writes()).toEqual([]);
      expect(db.read(SYNC_PATH)?.["leaseUntil"]).toBe(0);
    });

    it("doesn't write to its old calendar once it's unlinked mid-sync, even with nothing to book", async () => {
      db.seed("offices/o1/bookings/b1", bookingDoc());
      const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes("/events?")) await db.asFirestore().doc("offices/o1/rooms/r1").update({ calendar: null });
        return google.fetch(input, init);
      });

      const result = await runCalendarSync({ ...googleDeps(db, google), fetch: fetch as typeof globalThis.fetch }, ROOM);

      expect(result).toEqual({ outcome: "skipped" });
      expect(google.writes()).toEqual([]);
      expect(db.read("offices/o1/bookings/b1")?.["google"]).toBeUndefined();
    });

    it.each([
      ["with meetings to book", true],
      ["with nothing to book", false],
    ])("writes nothing once the room is unlinked and linked again to the same calendar mid-sync, %s", async (_, meeting) => {
      if (meeting) google.addEvent(CALENDAR_ID, timed("standup", NOW + HOUR, NOW + 2 * HOUR));
      db.seed("offices/o1/bookings/b1", bookingDoc());
      // What unlinking the room and linking it again leaves: its sync state started afresh.
      const relinked = { ...ROOM, calendarId: CALENDAR_ID, channel: null, leaseUntil: 0, dirty: false };
      const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes("/events?")) db.seed(SYNC_PATH, relinked);
        return google.fetch(input, init);
      });

      const result = await runCalendarSync({ ...googleDeps(db, google), fetch: fetch as typeof globalThis.fetch }, ROOM);

      expect(result).toEqual({ outcome: "skipped" });
      expect(fromEvent("standup")).toEqual([]);
      expect(google.writes()).toEqual([]);
      expect(db.read(SYNC_PATH)).toEqual(relinked);
    });

    it("doesn't bring back a room unlinked while it synced", async () => {
      const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes("/events?")) await db.asFirestore().doc(SYNC_PATH).delete();
        return google.fetch(input, init);
      });
      await runCalendarSync({ ...googleDeps(db, google), fetch: fetch as typeof globalThis.fetch }, ROOM);
      expect(db.read(SYNC_PATH)).toBeUndefined();
    });
  });
});

describe("removeGoogleBookings", () => {
  it("deletes a room's coming Google meetings and ends the one under way", async () => {
    google.addEvent(CALENDAR_ID, timed("later", NOW + HOUR, NOW + 2 * HOUR));
    google.addEvent(CALENDAR_ID, timed("now", NOW - HOUR, NOW + HOUR));
    google.addEvent(CALENDAR_ID, timed("done", NOW - 3 * HOUR, NOW - 2 * HOUR));
    google.addEvent(CALENDAR_ID, timed("released", NOW - 30 * MINUTE, NOW + HOUR));
    await sync();
    await db.asFirestore().doc(`offices/o1/bookings/${fromEvent("released")[0]!.id}`).update({ status: "released" });
    db.seed("offices/o1/bookings/b1", bookingDoc({ google: { calendarId: CALENDAR_ID, eventId: "e" } }));

    await expect(removeGoogleBookings(db.asFirestore(), ROOM, NOW)).resolves.toBe(2);

    expect(fromEvent("later")).toEqual([]);
    expect(fromEvent("now")[0]?.["status"]).toBe("ended");
    expect(fromEvent("done")[0]?.["status"]).toBe("confirmed");
    expect(fromEvent("released")[0]?.["status"]).toBe("released");
    expect(booking("b1")["status"]).toBe("confirmed");
    expect(db.read("offices/o1/rooms/r1")?.["bookingSeq"]).toBe(2);

    await expect(removeGoogleBookings(db.asFirestore(), ROOM, NOW)).resolves.toBe(0);
    expect(db.read("offices/o1/rooms/r1")?.["bookingSeq"]).toBe(2);
  });
});

describe("commitWrites", () => {
  const firestore = () => db.asFirestore();
  const creates = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      ref: firestore().doc(`offices/o1/bookings/x${i}`),
      data: { title: `T${i}` },
      create: true,
    }));

  it("writes in batches Firestore accepts", async () => {
    await commitWrites(firestore(), ROOM, creates(401));
    expect(bookings()).toHaveLength(401);
  });

  it("leaves out a write made from a booking that has changed or gone since", async () => {
    db.seed("offices/o1/bookings/b1", bookingDoc());
    const readAt = bookingDoc({ updatedAt: NOW - 2 * HOUR }).updatedAt;
    const write = (id: string) => ({ ref: firestore().doc(`offices/o1/bookings/${id}`), data: { title: "T" }, readAt });

    await expect(commitWrites(firestore(), ROOM, [write("b1"), write("gone")])).resolves.toBe(2);
    expect(booking("b1")["title"]).toBe("Planning");
  });

  it("counts the change on the room in every batch, so displays refresh even if a later one fails", async () => {
    const missing = { ref: firestore().doc("offices/o1/bookings/missing"), data: { title: "T" } };
    await expect(commitWrites(firestore(), ROOM, [...creates(400), missing])).rejects.toThrow("No document");
    expect(bookings()).toHaveLength(400);
    expect(db.read("offices/o1/rooms/r1")?.["bookingSeq"]).toBe(1);
  });
});
