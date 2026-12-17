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

import { logger } from "firebase-functions/v2";
import { GOOGLE_CONNECTIONS } from "../google/oauth";
import type { BookingDoc } from "../rooms/room-data";
import { createFakeFirestore } from "../testing/fake-firestore";
import { createFakeGoogleCalendar, type FakeGoogleCalendar } from "../testing/fake-google-calendar";
import { bookingDoc, CALENDAR_ID, googleDeps, HOUR, NOW, seedGoogleOffice } from "../testing/google-fixtures";
import { mirrorBookingToGoogle, runMirrorBooking } from "./mirror-booking-to-google";

const params = { officeId: "o1", bookingId: "b1" };
const written = (before: BookingDoc | undefined, after: BookingDoc | undefined) =>
  (mirrorBookingToGoogle as unknown as (event: unknown) => Promise<void>)({
    params,
    data: { before: { data: () => before }, after: { data: () => after } },
  });

let db: ReturnType<typeof createFakeFirestore>;
let google: FakeGoogleCalendar;

beforeEach(() => {
  vi.clearAllMocks();
  db = createFakeFirestore();
  google = createFakeGoogleCalendar(() => NOW);
  resolved.deps = googleDeps(db, google);
  seedGoogleOffice(db);
});

describe("mirrorBookingToGoogle", () => {
  it("copies a new booking to the room's calendar", async () => {
    const booking = bookingDoc();
    db.seed("offices/o1/bookings/b1", booking);

    await written(undefined, booking);

    expect(google.events("c_1@resource.calendar.google.com")).toHaveLength(1);
    expect(logger.info).toHaveBeenCalledWith("Booking copied to Google", { ...params, outcome: "inserted" });
  });

  it("stays quiet when there's nothing to copy", async () => {
    await runMirrorBooking(params, undefined, bookingDoc({ source: "google" }));
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("logs a change Google didn't take, for the room's next sync to put right", async () => {
    await db.asFirestore().doc(`${GOOGLE_CONNECTIONS}/o1`).delete();
    await expect(runMirrorBooking(params, undefined, bookingDoc())).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith("Couldn't copy a booking change to Google", expect.objectContaining(params));
  });

  it("tries a new description again while Google is briefly down, as no sync will", async () => {
    const link = { calendarId: CALENDAR_ID, eventId: "e1" };
    google.addEvent(CALENDAR_ID, { id: "e1" });
    const before = bookingDoc({ google: link });
    const described = bookingDoc({ google: link, description: "Bring the numbers" });
    db.seed("offices/o1/bookings/b1", described);
    google.failures.push({ match: "/events/e1", status: 503 });

    await expect(written(before, described)).rejects.toMatchObject({ status: 503 });
    await written(before, described);
    expect(google.event(CALENDAR_ID, "e1")?.description).toBe("Bring the numbers\n\nBooked by Ada in Board.");

    // A move Google didn't take waits for the room's sync, which compares times.
    const moved = bookingDoc({ google: link, description: "Bring the numbers", end: NOW + 3 * HOUR });
    db.seed("offices/o1/bookings/b1", moved);
    google.failures.push({ match: "/events/e1", status: 503 });
    await expect(written(described, moved)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith("Couldn't copy a booking change to Google", expect.objectContaining(params));
  });

  it("tries removing a deleted booking's event again while Google is briefly down, as no sync will", async () => {
    const deleted = bookingDoc({ google: { calendarId: CALENDAR_ID, eventId: "e1" } });
    google.addEvent(CALENDAR_ID, { id: "e1" });
    google.failures.push({ match: "/events/e1", status: 503 });

    await expect(written(deleted, undefined)).rejects.toMatchObject({ status: 503 });
    await written(deleted, undefined);
    expect(google.event(CALENDAR_ID, "e1")?.status).toBe("cancelled");

    google.failures.push({ match: "/events/e1", status: 403, reason: "forbidden" });
    await expect(written(deleted, undefined)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith("Couldn't copy a booking change to Google", expect.objectContaining(params));
  });
});
