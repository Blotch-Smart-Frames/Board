import { logger } from "firebase-functions/v2";
import {
  FieldValue,
  Timestamp,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
} from "firebase-admin/firestore";
import {
  dayKeyBounds,
  parseDayKey,
  WRITABLE_CALENDAR_ACCESS,
  type BookingOrganizer,
  type FirestoreTimestamp,
} from "@blotch/model";
import { hashSecret } from "../oauth/store";
import { MAX_BOOKING_MS, MINUTE } from "../rooms/booking-service";
import { bookingsRef, officeRef, roomRef, type BookingDoc, type OfficeDoc, type RoomDoc } from "../rooms/room-data";
import type { RoomRef } from "../rooms/room-task-queue";
import { createCalendarClient, type CalendarEvent, type EventTime } from "./calendar-client";
import { BOARD_EVENT_SUMMARY, insertBoardEvent, summaryFor } from "./mirror";
import { googleAccessToken, type GoogleDeps } from "./oauth";

export const DAY_MS = 24 * 60 * MINUTE;
/** Each sync reads the room's calendar from this long ago... */
export const SYNC_BEHIND_MS = DAY_MS;
/** ...to this far ahead. Later events come in as the window moves on. */
export const SYNC_AHEAD_MS = 30 * DAY_MS;
/** How long a sync holds a room, in case it dies without letting go. */
const LEASE_MS = 2 * MINUTE;
/** Runs one sync makes when more changes arrive while it works. */
const MAX_ROUNDS = 3;
/** Firestore caps a batch at 500 writes. */
const BATCH_SIZE = 400;
const MAX_TITLE_LENGTH = 200;
/** Board booking ids are Firestore ids. Anything else in an event isn't one of Board's. */
const BOOKING_ID = /^[A-Za-z0-9]{1,64}$/;

/** `calendarSync/{officeId}__{roomId}`: a linked room's sync state. Only the functions reach it. */
export const CALENDAR_SYNC = "calendarSync";

/** The push channel Google sends a calendar's changes on. */
export type WatchChannelRef = { id: string; resourceId: string; expiration: number };

export type CalendarSyncDoc = {
  officeId: string;
  roomId: string;
  calendarId: string;
  channel: WatchChannelRef | null;
  /** While a sync runs: when its hold on the room lapses. */
  leaseUntil: number;
  /** A sync was asked for while one ran, so the running one goes round again. */
  dirty: boolean;
};

export const calendarSyncRef = (db: Firestore, { officeId, roomId }: RoomRef) =>
  db.collection(CALENDAR_SYNC).doc(`${officeId}__${roomId}`);

export type SyncCounts = {
  /** Bookings made, changed or closed from Google events. */
  created: number;
  updated: number;
  closed: number;
  /** Board bookings added to, moved in or removed from Google. */
  inserted: number;
  patched: number;
  deleted: number;
  /** Changes Google refused; the next sync tries them again. */
  failed: number;
};

export type SyncResult =
  /** `more`: changes came in during the last round it had, so another sync should follow. */
  | { outcome: "synced"; counts: SyncCounts; more?: true }
  /** Another sync holds the room, and will go round again. */
  | { outcome: "busy" }
  /** The room isn't linked to a calendar, or the account isn't usable. */
  | { outcome: "skipped" };

type Span = { start: number; end: number };
type Window = { timeMin: number; timeMax: number };
type Write =
  | {
      ref: DocumentReference;
      data: Record<string, unknown>;
      create?: boolean;
      /** Made from the booking as it was then: left out if it has changed since. */
      readAt?: FirestoreTimestamp;
    }
  | { ref: DocumentReference; remove: true };

const sameTime = (a: FirestoreTimestamp | undefined, b: FirestoreTimestamp) =>
  a?.seconds === b.seconds && a.nanoseconds === b.nanoseconds;

function timeOf(time: EventTime | undefined, timeZone: string): number {
  if (time?.dateTime) return Date.parse(time.dateTime);
  // All-day events run from midnight to midnight where the office is.
  if (time?.date && parseDayKey(time.date)) return dayKeyBounds(time.date, timeZone).start;
  return Number.NaN;
}

/** When an event holds the room, or null when its times make no sense. */
export function eventSpan(event: CalendarEvent, timeZone: string): Span | null {
  const start = timeOf(event.start, timeZone);
  const end = timeOf(event.end, timeZone);
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : null;
}

/** Whether an event takes the room: not cancelled, marked busy, and not declined by the room. */
export const isBusy = (event: CalendarEvent) =>
  event.status !== "cancelled" &&
  event.transparency !== "transparent" &&
  !event.attendees?.some((attendee) => attendee.self && attendee.responseStatus === "declined");

/**
 * Splits an event into bookings no longer than a Board booking, so lookups
 * that reach back one booking's length still find all-day and multi-day
 * events. Only the pieces inside the window are returned; each piece's id
 * is fixed by the event and its place in it.
 */
export function eventPieces(calendarId: string, eventId: string, span: Span, window: Window) {
  const base = `g_${hashSecret(`${calendarId}:${eventId}`).slice(0, 40)}`;
  const pieces: (Span & { id: string })[] = [];
  for (let k = 0, start = span.start; start < span.end && start < window.timeMax; k += 1) {
    const end = Math.min(start + MAX_BOOKING_MS, span.end);
    if (end > window.timeMin) pieces.push({ id: `${base}_${k}`, start, end });
    start = end;
  }
  return pieces;
}

function organizerOf(event: CalendarEvent): BookingOrganizer {
  const email = event.organizer?.email ?? null;
  return { uid: null, name: event.organizer?.displayName || email || "Google Calendar", email };
}

const isPrivate = (event: CalendarEvent) => event.visibility === "private" || event.visibility === "confidential";

/** A private event keeps its title to itself. */
function titleOf(event: CalendarEvent): string {
  if (isPrivate(event)) return "";
  return (event.summary ?? "").trim().slice(0, MAX_TITLE_LENGTH);
}

/** What stops a booking that's no longer in Google: cancelled if it hasn't started, ended if it has. */
export function closeFields(booking: BookingDoc, now: number): Record<string, unknown> | null {
  if (booking.end.toMillis() <= now) return null;
  const at = Timestamp.fromMillis(now);
  return booking.start.toMillis() > now
    ? { status: "cancelled", endedAt: at, checkInDeadline: null }
    : { status: "ended", end: at, endedAt: at, checkInDeadline: null };
}

/**
 * Writes in batches, each counting the change on the room so its displays
 * refresh, even if a later batch fails. Returns how many writes it left out
 * because their booking changed after the sync read it.
 *
 * Given the calendar the writes came from, or null for none, each batch
 * first checks that the room still uses it: once the room is unlinked, and
 * its Google bookings cleared, a sync still under way writes nothing more,
 * and this returns null. Given the sync's lease, it also checks the sync
 * still holds it, which covers the room being unlinked and linked again to
 * the same calendar, as that starts its sync state afresh. With no writes it
 * still checks, as the sync's calls to Google wait on the answer.
 */
export async function commitWrites(
  db: Firestore,
  room: RoomRef,
  writes: Write[],
  calendarId?: string | null,
  lease?: number,
): Promise<number | null> {
  const roomDoc = roomRef(db, room.officeId, room.roomId);
  const syncDoc = calendarSyncRef(db, room);
  const uses = (snap: DocumentSnapshot) => ((snap.data() as RoomDoc | undefined)?.calendar?.id ?? null) === calendarId;
  const holds = (snap: DocumentSnapshot) => (snap.data() as CalendarSyncDoc | undefined)?.leaseUntil === lease;
  if (writes.length === 0) {
    if (calendarId !== undefined && !uses(await roomDoc.get())) return null;
    return lease === undefined || holds(await syncDoc.get()) ? 0 : null;
  }
  let stale = 0;
  for (let i = 0; i < writes.length; i += BATCH_SIZE) {
    const batch = writes.slice(i, i + BATCH_SIZE);
    const left = await db.runTransaction(async (tx) => {
      if (calendarId !== undefined && !uses(await tx.get(roomDoc))) return null;
      if (lease !== undefined && !holds(await tx.get(syncDoc))) return null;
      const changed = new Set<Write>();
      for (const write of batch) {
        if ("remove" in write || !write.readAt) continue;
        const current = (await tx.get(write.ref)).data() as BookingDoc | undefined;
        if (!sameTime(current?.updatedAt, write.readAt)) changed.add(write);
      }
      for (const write of batch) {
        if (changed.has(write)) continue;
        if ("remove" in write) {
          tx.delete(write.ref);
          continue;
        }
        const stamped = { ...write.data, updatedAt: FieldValue.serverTimestamp() };
        if (write.create) tx.set(write.ref, stamped);
        else tx.update(write.ref, stamped);
      }
      tx.update(roomDoc, { bookingSeq: FieldValue.increment(1) });
      return changed.size;
    });
    if (left === null) return null;
    stale += left;
  }
  return stale;
}

/**
 * Brings a room's bookings and its Google calendar together, for the
 * window around now:
 * - Each busy event becomes `google` bookings, which follow the event as
 *   it changes and close when it goes.
 * - Board's own bookings follow edits made to their events in Google, and
 *   changes Google missed are sent again: whichever side changed last wins.
 * - Board bookings not yet in Google are added, when Board can write there.
 */
async function syncOnce(
  deps: GoogleDeps,
  room: RoomRef,
  state: CalendarSyncDoc,
  lease: number,
): Promise<{ counts: SyncCounts; again: boolean } | null> {
  const { db } = deps;
  const [officeSnap, roomSnap] = await Promise.all([
    officeRef(db, room.officeId).get(),
    roomRef(db, room.officeId, room.roomId).get(),
  ]);
  const office = officeSnap.data() as OfficeDoc | undefined;
  const roomDoc = roomSnap.data() as RoomDoc | undefined;
  const calendar = roomDoc?.calendar;
  if (!office || !roomDoc || calendar?.id !== state.calendarId || office.google?.status !== "connected") {
    return null;
  }

  const now = deps.now();
  const { timeZone } = office;
  const window: Window = { timeMin: now - SYNC_BEHIND_MS, timeMax: now + SYNC_AHEAD_MS };
  const bookings = bookingsRef(db, room.officeId);
  const client = createCalendarClient(deps.fetch, await googleAccessToken(deps, room.officeId));
  const [events, stored] = await Promise.all([
    client.listEvents(calendar.id, window),
    bookings
      .where("roomId", "==", room.roomId)
      .where("start", ">=", Timestamp.fromMillis(window.timeMin - MAX_BOOKING_MS))
      .where("start", "<", Timestamp.fromMillis(window.timeMax))
      .get(),
  ]);

  const counts: SyncCounts = { created: 0, updated: 0, closed: 0, inserted: 0, patched: 0, deleted: 0, failed: 0 };
  const writes: Write[] = [];
  /** Changes to send Google, each counted once Google takes it. */
  const calls: { count: "inserted" | "patched" | "deleted"; send: () => Promise<unknown> }[] = [];
  const deadline = (start: number, end: number, whole: boolean) =>
    roomDoc.checkIn.required && whole
      ? Timestamp.fromMillis(Math.min(start + roomDoc.checkIn.releaseAfterMinutes * MINUTE, end))
      : null;

  type Own = { id: string; booking: BookingDoc };
  const own = new Map<string, Own>();
  const pulled = new Map<string, BookingDoc>();
  const unlinked: Own[] = [];
  for (const doc of stored.docs) {
    const booking = doc.data() as BookingDoc;
    if (booking.source === "google") pulled.set(doc.id, booking);
    else if (booking.google?.calendarId === calendar.id) own.set(booking.google.eventId, { id: doc.id, booking });
    else if (!booking.google) unlinked.push({ id: doc.id, booking });
  }

  // Board's events moved in Google from outside the window still belong to their bookings.
  for (const event of events) {
    const bookingId = event.extendedProperties?.private?.boardBookingId;
    if (own.has(event.id) || !bookingId || !BOOKING_ID.test(bookingId)) continue;
    const booking = (await bookings.doc(bookingId).get()).data() as BookingDoc | undefined;
    if (booking?.google?.calendarId === calendar.id && booking.google.eventId === event.id) {
      own.set(event.id, { id: bookingId, booking });
    }
  }

  function reconcileOwn({ id, booking }: Own, event: CalendarEvent) {
    const { calendarId, eventId } = booking.google!;
    const start = booking.start.toMillis();
    const end = booking.end.toMillis();
    if (booking.status === "cancelled" || booking.status === "released") {
      calls.push({ count: "deleted", send: () => client.deleteEvent(calendarId, eventId) });
      return;
    }
    const span = eventSpan(event, timeZone);
    if (booking.status === "ended") {
      if (span?.end !== end) {
        calls.push({ count: "patched", send: () => client.patchEvent(calendarId, eventId, { end }) });
      }
      return;
    }
    // A private event's title stays out of Board, and Board leaves it be in Google.
    const hidden = isPrivate(event);
    const summary = (event.summary ?? "").trim();
    if (span?.start === start && span.end === end && (hidden || summary === summaryFor(booking))) return;
    const googleWins =
      span !== null &&
      span.end - span.start <= MAX_BOOKING_MS &&
      Date.parse(event.updated ?? "") > booking.updatedAt.toMillis();
    if (!googleWins) {
      calls.push({
        count: "patched",
        send: () =>
          client.patchEvent(calendarId, eventId, { ...(!hidden && { summary: summaryFor(booking) }), start, end }),
      });
      return;
    }
    const moved = span.start !== start || span.end !== end;
    writes.push({
      ref: bookings.doc(id),
      data: {
        ...(!hidden && { title: summary === BOARD_EVENT_SUMMARY ? "" : summary.slice(0, MAX_TITLE_LENGTH) }),
        start: Timestamp.fromMillis(span.start),
        end: Timestamp.fromMillis(span.end),
        ...(moved && !booking.checkedInAt && { checkInDeadline: deadline(span.start, span.end, true) }),
        "google.syncedAt": now,
      },
      readAt: booking.updatedAt,
    });
    counts.updated += 1;
  }

  type Pulled = Span & { title: string; organizer: BookingOrganizer; whole: boolean; eventId: string };
  const desired = new Map<string, Pulled>();
  const seen = new Set<string>();
  for (const event of events) {
    const mine = own.get(event.id);
    if (mine) {
      seen.add(event.id);
      reconcileOwn(mine, event);
      continue;
    }
    const span = isBusy(event) ? eventSpan(event, timeZone) : null;
    if (!span) continue;
    const whole = span.end - span.start <= MAX_BOOKING_MS;
    for (const piece of eventPieces(calendar.id, event.id, span, window)) {
      desired.set(piece.id, { ...piece, title: titleOf(event), organizer: organizerOf(event), whole, eventId: event.id });
    }
  }

  // Board's events that weren't listed were deleted in Google, or moved out of the window.
  for (const [eventId, mine] of own) {
    if (seen.has(eventId) || mine.booking.status !== "confirmed" || mine.booking.end.toMillis() <= now) continue;
    const event = await client.getEvent(calendar.id, eventId);
    if (event && event.status !== "cancelled") {
      reconcileOwn(mine, event);
      continue;
    }
    writes.push({ ref: bookings.doc(mine.id), data: { ...closeFields(mine.booking, now), "google.syncedAt": now } });
    counts.closed += 1;
  }

  for (const [id, next] of desired) {
    const existing = pulled.get(id);
    pulled.delete(id);
    if (!existing) {
      writes.push({
        ref: bookings.doc(id),
        create: true,
        data: {
          roomId: room.roomId,
          title: next.title,
          organizer: next.organizer,
          start: Timestamp.fromMillis(next.start),
          end: Timestamp.fromMillis(next.end),
          status: "confirmed",
          source: "google",
          // A meeting found already under way isn't given back for missing check-in.
          checkInDeadline: next.start > now ? deadline(next.start, next.end, next.whole) : null,
          checkedInAt: null,
          endedAt: null,
          google: { calendarId: calendar.id, eventId: next.eventId },
          createdBy: "google",
          createdAt: FieldValue.serverTimestamp(),
        },
      });
      counts.created += 1;
      continue;
    }
    const changes = pulledChanges(existing, next, deadline(next.start, next.end, next.whole), now);
    if (changes) {
      writes.push({ ref: bookings.doc(id), data: changes });
      counts.updated += 1;
    }
  }

  // Google bookings with no event left: deleted, declined, marked free or moved away.
  for (const [id, booking] of pulled) {
    const fields = booking.status === "confirmed" ? closeFields(booking, now) : null;
    if (!fields) continue;
    writes.push({ ref: bookings.doc(id), data: { ...fields, "google.closedAt": now } });
    counts.closed += 1;
  }

  if (WRITABLE_CALENDAR_ACCESS.includes(calendar.access)) {
    for (const { id, booking } of unlinked) {
      if (booking.status !== "confirmed" || booking.end.toMillis() <= now) continue;
      calls.push({
        count: "inserted",
        send: () =>
          insertBoardEvent(db, client, { officeId: room.officeId, calendarId: calendar.id, bookingId: id }, booking),
      });
    }
  }

  const stale = await commitWrites(db, room, writes, calendar.id, lease);
  if (stale === null) return null;
  // A booking changed in Board meanwhile: the next round reads it again and settles it.
  counts.updated -= stale;
  for (const { count, send } of calls) {
    try {
      await send();
      counts[count] += 1;
    } catch (error) {
      // One refused change shouldn't hold up the rest. The next sync tries it again.
      logger.warn("Google refused a change to a room's calendar", { ...room, error });
      counts.failed += 1;
    }
  }
  return { counts, again: stale > 0 };
}

/**
 * The changes that bring a `google` booking in line with its event. One
 * Board released or ended keeps that, unless the meeting moves; one the
 * sync closed comes back if the event does.
 */
function pulledChanges(
  existing: BookingDoc,
  next: Span & { title: string; organizer: BookingOrganizer },
  checkInDeadline: Timestamp | null,
  now: number,
): Record<string, unknown> | null {
  const startMoved = existing.start.toMillis() !== next.start;
  const endMoved = existing.end.toMillis() !== next.end;
  const closedBySync = existing.status === "cancelled" || existing.google?.closedAt !== undefined;
  const revive = existing.status !== "confirmed" && (closedBySync || startMoved);
  if (existing.status !== "confirmed" && !revive) {
    return existing.title === next.title ? null : { title: next.title };
  }
  const changes: Record<string, unknown> = {};
  if (existing.title !== next.title) changes.title = next.title;
  if (existing.organizer.name !== next.organizer.name || existing.organizer.email !== next.organizer.email) {
    changes.organizer = next.organizer;
  }
  if (startMoved || revive) changes.start = Timestamp.fromMillis(next.start);
  if (endMoved || revive) changes.end = Timestamp.fromMillis(next.end);
  if (revive) {
    Object.assign(changes, {
      status: "confirmed",
      checkedInAt: null,
      endedAt: null,
      // A meeting already under way isn't given back for missing check-in.
      checkInDeadline: next.start > now ? checkInDeadline : null,
      "google.closedAt": FieldValue.delete(),
    });
  } else if ((startMoved || endMoved) && !existing.checkedInAt) {
    changes.checkInDeadline = checkInDeadline;
  }
  return Object.keys(changes).length > 0 ? changes : null;
}

/**
 * Syncs a linked room with its Google calendar. Only one sync runs for a
 * room at a time: one asked for meanwhile marks the room, and the running
 * sync goes round again, so no change is missed or applied out of order.
 */
export async function runCalendarSync(deps: GoogleDeps, room: RoomRef): Promise<SyncResult> {
  const { db } = deps;
  const ref = calendarSyncRef(db, room);
  /** The lease this sync holds. A sync that no longer holds it lets the newer one be. */
  let lease = 0;
  const claim = await db.runTransaction(async (tx) => {
    const state = (await tx.get(ref)).data() as CalendarSyncDoc | undefined;
    if (!state) return null;
    if (state.leaseUntil > deps.now()) {
      tx.update(ref, { dirty: true });
      return "busy" as const;
    }
    lease = deps.now() + LEASE_MS;
    tx.update(ref, { leaseUntil: lease, dirty: false });
    return state;
  });
  if (!claim) return { outcome: "skipped" };
  if (claim === "busy") return { outcome: "busy" };

  /**
   * Lets go of the room, unless there's more to do and a round left. Says
   * whether to go round again, or there's more to do with no round left.
   */
  const goAgain = (round: number, more = false) =>
    db.runTransaction(async (tx) => {
      const state = (await tx.get(ref)).data() as CalendarSyncDoc | undefined;
      // Unlinked, linked afresh, or taken over once the lease ran out: the room is another sync's now.
      if (state?.leaseUntil !== lease) return "done";
      const pending = state.dirty || more;
      const again = pending && round < MAX_ROUNDS;
      if (again) lease = deps.now() + LEASE_MS;
      tx.update(ref, again ? { dirty: false, leaseUntil: lease } : { leaseUntil: 0 });
      return again ? "again" : pending ? "more" : "done";
    });

  const total: SyncCounts = { created: 0, updated: 0, closed: 0, inserted: 0, patched: 0, deleted: 0, failed: 0 };
  for (let round = 1; ; round += 1) {
    let result: Awaited<ReturnType<typeof syncOnce>>;
    try {
      result = await syncOnce(deps, room, claim, lease);
    } catch (error) {
      await goAgain(MAX_ROUNDS);
      throw error;
    }
    if (!result) {
      await goAgain(MAX_ROUNDS);
      return { outcome: "skipped" };
    }
    for (const key of Object.keys(total) as (keyof SyncCounts)[]) total[key] += result.counts[key];
    const next = await goAgain(round, result.again);
    if (next !== "again") return { outcome: "synced", counts: total, ...(next === "more" && { more: true as const }) };
  }
}

/**
 * Takes a room's `google` bookings away once it stops using a calendar:
 * ones still to come are deleted, and one under way ends now. Given `keep`,
 * the calendar the room uses now, it leaves that calendar's alone and takes
 * every other one's, including those of a calendar whose change was skipped
 * as out of date (see runWatchRoomCalendar); and it writes nothing once the
 * room no longer uses `keep`, as the newer change takes over.
 */
export async function removeGoogleBookings(
  db: Firestore,
  room: RoomRef,
  now: number,
  keep?: string | null,
): Promise<number> {
  const stored = await bookingsRef(db, room.officeId)
    .where("roomId", "==", room.roomId)
    .where("start", ">=", Timestamp.fromMillis(now - MAX_BOOKING_MS))
    .get();
  const writes: Write[] = [];
  for (const doc of stored.docs) {
    const booking = doc.data() as BookingDoc;
    if (booking.source !== "google" || booking.end.toMillis() <= now) continue;
    if (keep !== undefined && booking.google?.calendarId === keep) continue;
    if (booking.start.toMillis() > now) writes.push({ ref: doc.ref, remove: true });
    else if (booking.status === "confirmed") writes.push({ ref: doc.ref, data: closeFields(booking, now)! });
  }
  return (await commitWrites(db, room, writes, keep)) === null ? 0 : writes.length;
}
