import { logger } from "firebase-functions/v2";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import { WRITABLE_CALENDAR_ACCESS } from "@blotch/model";
import { hashSecret } from "../oauth/store";
import { MAX_BOOKING_MS } from "../rooms/booking-service";
import { bookingsRef, roomRef, type BookingDoc, type RoomDoc } from "../rooms/room-data";
import type { RoomRef } from "../rooms/room-task-queue";
import { createCalendarClient, type CalendarClient, type EventInput } from "./calendar-client";
import { googleAccessToken, type GoogleDeps } from "./oauth";

/** What a Board booking without a title is called in Google. */
export const BOARD_EVENT_SUMMARY = "Booked in Board";

export const summaryFor = (booking: Pick<BookingDoc, "title">) => booking.title || BOARD_EVENT_SUMMARY;

/**
 * The Google event id for a Board booking. It's fixed by the booking, so a
 * retried write finds the event already there instead of making another;
 * hex digits are valid in Google's base32hex event ids.
 */
export const boardEventId = (bookingId: string) => hashSecret(`board:${bookingId}`);

/** The event's description: the meeting's own, then who booked it. */
export const descriptionFor = (booking: Pick<BookingDoc, "description" | "organizer">) =>
  [booking.description?.trim(), `Booked by ${booking.organizer.name} in Board.`]
    .filter(Boolean)
    .join("\n\n");

function eventFor(bookingId: string, booking: BookingDoc): EventInput {
  return {
    summary: summaryFor(booking),
    description: descriptionFor(booking),
    start: booking.start.toMillis(),
    end: booking.end.toMillis(),
    boardBookingId: bookingId,
  };
}

/** Adds a Board booking to a calendar, and links the booking to the event. */
export async function insertBoardEvent(
  db: Firestore,
  client: CalendarClient,
  { officeId, calendarId, bookingId }: { officeId: string; calendarId: string; bookingId: string },
  booking: BookingDoc,
): Promise<void> {
  const eventId = boardEventId(bookingId);
  await client.insertEvent(calendarId, { id: eventId, ...eventFor(bookingId, booking) });
  await bookingsRef(db, officeId).doc(bookingId).update({ google: { calendarId, eventId } });
}

export type MirrorOutcome = "inserted" | "patched" | "ended" | "deleted" | null;

const moves = (a: BookingDoc, b: BookingDoc) =>
  a.start.toMillis() !== b.start.toMillis() || a.end.toMillis() !== b.end.toMillis();

/**
 * Whether a change edits a booking's description. The room's sync compares
 * titles and times with Google, not descriptions, so it can't put a missed
 * one right (see runMirrorBooking).
 */
export const redescribes = (before: BookingDoc | undefined, after: BookingDoc | undefined) =>
  !!before && !!after && (before.description ?? "") !== (after.description ?? "");

/**
 * Carries a change to a booking made in Board (or at the door) over to the
 * room's Google calendar: a new booking becomes an event, a moved one moves
 * it, an ended one shortens it, and a cancelled, released or deleted one
 * removes it, so the room is free in Google too. Bookings that came from
 * Google are left alone, as are rooms whose calendar Board can't write to.
 * A missed change is put right by the next sync of the room.
 */
export async function mirrorBooking(
  deps: GoogleDeps,
  { officeId, bookingId }: { officeId: string; bookingId: string },
  before: BookingDoc | undefined,
  after: BookingDoc | undefined,
): Promise<MirrorOutcome> {
  const booking = (after ?? before) as BookingDoc;
  if (booking.source === "google") return null;
  // The sync copied this change from Google. Sending it back could undo a later edit there.
  if (after && (after.google?.syncedAt ?? null) !== (before?.google?.syncedAt ?? null)) return null;
  const link = after?.google ?? before?.google ?? null;
  const client = async () => createCalendarClient(deps.fetch, await googleAccessToken(deps, officeId));

  if (!after) {
    // Deleted with its room. Past meetings stay in Google as a record.
    const current = before?.status === "confirmed" && before.end.toMillis() > deps.now();
    if (!link || !current) return null;
    await (await client()).deleteEvent(link.calendarId, link.eventId);
    return "deleted";
  }

  if (after.status !== "confirmed") {
    // Act once: as it stops being confirmed, or if its event was linked after that.
    const stopped = before?.status === "confirmed" || (!before?.google && !!after.google);
    if (!link || !stopped) return null;
    const calendar = await client();
    if (after.status === "ended") {
      await calendar.patchEvent(link.calendarId, link.eventId, { end: after.end.toMillis() });
      return "ended";
    }
    await calendar.deleteEvent(link.calendarId, link.eventId);
    return "deleted";
  }

  if (link) {
    // Just linked, the event already has these details; otherwise only real changes go over.
    if (!before?.google) return null;
    const renamed = before.title !== after.title;
    const redescribed = redescribes(before, after);
    const moved = moves(before, after);
    if (!renamed && !redescribed && !moved) return null;
    // Changes can arrive out of order, and Google would take a late one as the newest edit:
    // send the booking as it is now. Once it stops, or goes, its own change sees to Google.
    // Without a link any more, the room moved to another calendar (see releaseBoardEvents).
    const current = (await bookingsRef(deps.db, officeId).doc(bookingId).get()).data() as BookingDoc | undefined;
    if (current?.status !== "confirmed" || !current.google) return null;
    // The title only when this change renamed it, so moving a meeting doesn't overwrite one made
    // private in Google (which the sync keeps out of Board). The description likewise. The times
    // always: any patch makes the event newer than the booking, so the sync would take times
    // Google missed for a move made since, and undo the move in Board.
    const { summary, description, start, end } = eventFor(bookingId, current);
    await (await client()).patchEvent(current.google.calendarId, current.google.eventId, {
      ...(renamed && { summary }),
      ...(redescribed && { description }),
      start,
      end,
    });
    return "patched";
  }

  const room = (await roomRef(deps.db, officeId, after.roomId).get()).data() as RoomDoc | undefined;
  const calendar = room?.calendar;
  if (!calendar || !WRITABLE_CALENDAR_ACCESS.includes(calendar.access)) return null;
  await insertBoardEvent(deps.db, await client(), { officeId, calendarId: calendar.id, bookingId }, after);
  return "inserted";
}

/**
 * Takes a room's Board bookings off every calendar but `keep`, the one it
 * uses now. Ones still to come or under way leave the calendar they're on
 * and lose their link, so the room's next sync puts them on its calendar, if
 * it has one. Every calendar, not just the last one: when changes arrive out
 * of order, one the room moved on from skips its share (see
 * runWatchRoomCalendar). It stops once the room no longer uses `keep`, as
 * the newer change takes over. Returns how many it took off.
 */
export async function releaseBoardEvents(
  deps: GoogleDeps,
  room: RoomRef,
  keep: string | null,
  now: number,
): Promise<number> {
  const stored = await bookingsRef(deps.db, room.officeId)
    .where("roomId", "==", room.roomId)
    .where("start", ">=", Timestamp.fromMillis(now - MAX_BOOKING_MS))
    .get();
  const linked = stored.docs.filter((doc) => {
    const booking = doc.data() as BookingDoc;
    return (
      booking.source !== "google" &&
      booking.status === "confirmed" &&
      booking.end.toMillis() > now &&
      !!booking.google &&
      booking.google.calendarId !== keep
    );
  });
  const current = roomRef(deps.db, room.officeId, room.roomId);
  let client: Promise<CalendarClient> | undefined;
  let released = 0;
  for (const doc of linked) {
    const moved = await deps.db.runTransaction(async (tx) => {
      const uses = ((await tx.get(current)).data() as RoomDoc | undefined)?.calendar?.id ?? null;
      if (uses !== keep) return false;
      tx.update(doc.ref, { google: null });
      return true;
    });
    if (!moved) break;
    released += 1;
    const { calendarId, eventId } = (doc.data() as BookingDoc).google!;
    try {
      client ??= googleAccessToken(deps, room.officeId).then((token) => createCalendarClient(deps.fetch, token));
      await (await client).deleteEvent(calendarId, eventId);
    } catch (error) {
      // It stays on the old calendar, but the booking has moved to the new one.
      logger.warn("Couldn't take a booking off a room's old calendar", { ...room, bookingId: doc.id, error });
    }
  }
  return released;
}
