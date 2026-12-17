import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import type { BookingDoc } from "../rooms/room-data";
import { createFakeFirestore } from "../testing/fake-firestore";
import { createFakeGoogleCalendar, type FakeGoogleCalendar } from "../testing/fake-google-calendar";
import {
  bookingDoc,
  CALENDAR_ID,
  googleDeps,
  HOUR,
  NOW,
  seedGoogleOffice,
  writableCalendar,
} from "../testing/google-fixtures";
import { boardEventId, mirrorBooking } from "./mirror";

let db: ReturnType<typeof createFakeFirestore>;
let google: FakeGoogleCalendar;

const EVENT_ID = boardEventId("b1");
const link = { calendarId: CALENDAR_ID, eventId: EVENT_ID };
const mirror = (before: BookingDoc | undefined, after: BookingDoc | undefined) =>
  mirrorBooking(googleDeps(db, google), { officeId: "o1", bookingId: "b1" }, before, after);

/** A booking already in Google, as the mirror left it. */
function linked(fields: Parameters<typeof bookingDoc>[0] = {}) {
  google.addEvent(CALENDAR_ID, {
    id: EVENT_ID,
    summary: "Planning",
    start: { dateTime: new Date(NOW + HOUR).toISOString() },
    end: { dateTime: new Date(NOW + 2 * HOUR).toISOString() },
  });
  return bookingDoc({ google: link, ...fields });
}

beforeEach(() => {
  db = createFakeFirestore();
  google = createFakeGoogleCalendar(() => NOW);
  seedGoogleOffice(db);
});

describe("mirrorBooking", () => {
  it("puts a new Board booking on the room's calendar and links the two", async () => {
    const booking = bookingDoc();
    db.seed("offices/o1/bookings/b1", booking);

    await expect(mirror(undefined, booking)).resolves.toBe("inserted");

    expect(google.event(CALENDAR_ID, EVENT_ID)).toMatchObject({
      summary: "Planning",
      description: "Booked by Ada in Board.",
      start: { dateTime: new Date(NOW + HOUR).toISOString() },
      end: { dateTime: new Date(NOW + 2 * HOUR).toISOString() },
      extendedProperties: { private: { boardBookingId: "b1" } },
    });
    expect(db.read("offices/o1/bookings/b1")?.["google"]).toEqual(link);
  });

  it("puts a booking's description on its event, above who booked it", async () => {
    const booking = bookingDoc({ description: "## Agenda\n- Roadmap" });
    db.seed("offices/o1/bookings/b1", booking);
    await mirror(undefined, booking);
    expect(google.event(CALENDAR_ID, EVENT_ID)?.description).toBe(
      "## Agenda\n- Roadmap\n\nBooked by Ada in Board.",
    );
  });

  it("sends a new description, but leaves one written in Google when only the time moves", async () => {
    const before = linked();
    google.addEvent(CALENDAR_ID, { ...google.event(CALENDAR_ID, EVENT_ID)!, description: "Edited in Google" });
    const moved = bookingDoc({ google: link, end: NOW + 3 * HOUR });
    db.seed("offices/o1/bookings/b1", moved);
    await expect(mirror(before, moved)).resolves.toBe("patched");
    expect(google.event(CALENDAR_ID, EVENT_ID)?.description).toBe("Edited in Google");

    const described = bookingDoc({ google: link, end: NOW + 3 * HOUR, description: "Bring the numbers" });
    db.seed("offices/o1/bookings/b1", described);
    await expect(mirror(moved, described)).resolves.toBe("patched");
    expect(google.event(CALENDAR_ID, EVENT_ID)?.description).toBe(
      "Bring the numbers\n\nBooked by Ada in Board.",
    );
  });

  it("sends only what a change edited, so a move made in Google that Board hasn't seen yet stays", async () => {
    const before = linked();
    // Moved an hour later in Google; the room's sync hasn't brought it over yet.
    const later = { start: { dateTime: new Date(NOW + 2 * HOUR).toISOString() }, end: { dateTime: new Date(NOW + 3 * HOUR).toISOString() } };
    google.addEvent(CALENDAR_ID, { ...google.event(CALENDAR_ID, EVENT_ID)!, ...later });
    const described = bookingDoc({ google: link, description: "Bring the numbers" });
    db.seed("offices/o1/bookings/b1", described);

    await expect(mirror(before, described)).resolves.toBe("patched");

    expect(google.event(CALENDAR_ID, EVENT_ID)).toMatchObject({
      summary: "Planning",
      description: "Bring the numbers\n\nBooked by Ada in Board.",
      ...later,
    });
  });

  it("names an untitled booking after Board", async () => {
    const booking = bookingDoc({ title: "" });
    db.seed("offices/o1/bookings/b1", booking);
    await mirror(undefined, booking);
    expect(google.event(CALENDAR_ID, EVENT_ID)?.summary).toBe("Booked in Board");
  });

  it("leaves rooms without a calendar Board can write to", async () => {
    seedGoogleOffice(db, { calendar: { ...writableCalendar, access: "reader" } });
    await expect(mirror(undefined, bookingDoc())).resolves.toBeNull();
    seedGoogleOffice(db, { calendar: null });
    await expect(mirror(undefined, bookingDoc())).resolves.toBeNull();
    await db.asFirestore().doc("offices/o1/rooms/r1").delete();
    await expect(mirror(undefined, bookingDoc())).resolves.toBeNull();
    expect(google.fetch).not.toHaveBeenCalled();
  });

  it("leaves meetings that came from Google alone", async () => {
    const booking = bookingDoc({ source: "google", google: link });
    await expect(mirror(undefined, booking)).resolves.toBeNull();
    await expect(mirror(booking, undefined)).resolves.toBeNull();
    expect(google.fetch).not.toHaveBeenCalled();
  });

  it("doesn't send back a change the sync copied from Google", async () => {
    const before = linked();
    const after = bookingDoc({ google: { ...link, syncedAt: NOW }, start: NOW + 3 * HOUR, end: NOW + 4 * HOUR });
    await expect(mirror(before, after)).resolves.toBeNull();
    expect(google.writes()).toEqual([]);
  });

  it("moves the event with its booking, and ignores changes Google doesn't show", async () => {
    const before = linked();

    await expect(mirror(before, { ...before, checkedInAt: before.start })).resolves.toBeNull();
    await expect(mirror(bookingDoc(), before)).resolves.toBeNull();
    expect(google.writes()).toEqual([]);

    const moved = linked({ title: "", end: NOW + 3 * HOUR });
    db.seed("offices/o1/bookings/b1", moved);
    await expect(mirror(before, moved)).resolves.toBe("patched");
    expect(google.event(CALENDAR_ID, EVENT_ID)).toMatchObject({
      summary: "Booked in Board",
      end: { dateTime: new Date(NOW + 3 * HOUR).toISOString() },
    });
  });

  it("sends the booking as it is now, so an older change running late can't undo a newer one", async () => {
    const before = linked();
    const extended = linked({ end: NOW + 3 * HOUR });
    db.seed("offices/o1/bookings/b1", linked({ end: NOW + 4 * HOUR }));

    await expect(mirror(before, extended)).resolves.toBe("patched");
    expect(google.event(CALENDAR_ID, EVENT_ID)?.end).toEqual({ dateTime: new Date(NOW + 4 * HOUR).toISOString() });

    db.seed("offices/o1/bookings/b1", linked({ status: "cancelled" }));
    await expect(mirror(before, extended)).resolves.toBeNull();
    // Its room moved to another calendar since; the room's sync puts it there.
    db.seed("offices/o1/bookings/b1", linked({ google: null }));
    await expect(mirror(before, extended)).resolves.toBeNull();
  });

  it("moves an event without sending its title, so one made private in Google stays", async () => {
    const before = linked();
    const extended = linked({ end: NOW + 3 * HOUR });
    google.addEvent(CALENDAR_ID, { ...google.event(CALENDAR_ID, EVENT_ID)!, summary: "1:1 with Ada", visibility: "private" });
    db.seed("offices/o1/bookings/b1", extended);

    await expect(mirror(before, extended)).resolves.toBe("patched");

    expect(google.event(CALENDAR_ID, EVENT_ID)).toMatchObject({
      summary: "1:1 with Ada",
      end: { dateTime: new Date(NOW + 3 * HOUR).toISOString() },
    });
  });

  it("shortens the event of a meeting ended early", async () => {
    const before = linked();
    const ended = bookingDoc({ google: link, status: "ended", end: NOW + 90 * 60_000 });

    await expect(mirror(before, ended)).resolves.toBe("ended");
    expect(google.event(CALENDAR_ID, EVENT_ID)?.end).toEqual({
      dateTime: new Date(NOW + 90 * 60_000).toISOString(),
    });
    await expect(mirror(ended, { ...ended, title: "Renamed" })).resolves.toBeNull();
  });

  it("removes the event of a cancelled or released booking", async () => {
    const before = linked();
    await expect(mirror(before, bookingDoc({ google: link, status: "released" }))).resolves.toBe("deleted");
    expect(google.event(CALENDAR_ID, EVENT_ID)?.status).toBe("cancelled");
  });

  it("removes the event of a booking cancelled before its event was linked", async () => {
    const cancelled = bookingDoc({ status: "cancelled" });
    await expect(mirror(bookingDoc(), cancelled)).resolves.toBeNull();

    const late = linked({ status: "cancelled" });
    await expect(mirror(cancelled, late)).resolves.toBe("deleted");
    expect(google.event(CALENDAR_ID, EVENT_ID)?.status).toBe("cancelled");
  });

  it("removes upcoming events of a deleted room's bookings, but keeps past ones", async () => {
    await expect(mirror(linked({ start: NOW - 3 * HOUR, end: NOW - 2 * HOUR }), undefined)).resolves.toBeNull();
    await expect(mirror(linked({ status: "cancelled" }), undefined)).resolves.toBeNull();
    await expect(mirror(bookingDoc(), undefined)).resolves.toBeNull();
    expect(google.writes()).toEqual([]);

    await expect(mirror(linked(), undefined)).resolves.toBe("deleted");
    expect(google.writes()).toEqual([`DELETE /calendars/${CALENDAR_ID}/events/${EVENT_ID}`]);
  });

  it("removes the event of a deleted booking the sync once updated from Google", async () => {
    const edited = linked({ google: { ...link, syncedAt: NOW - HOUR } });
    await expect(mirror(edited, undefined)).resolves.toBe("deleted");
    expect(google.event(CALENDAR_ID, EVENT_ID)?.status).toBe("cancelled");
  });
});
