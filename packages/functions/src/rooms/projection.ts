import {
  roomStateAt,
  zonedDayBounds,
  type PublicBooking,
  type RoomDisplayPayload,
  type RoomPrivacy,
  type RoomTimelineEntry,
} from "@blotch/model";
import type { BookingDoc, OfficeDoc, RoomDoc } from "./room-data";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A booking as the room's privacy setting lets a door display or walk-up page show it. */
export function toPublicBooking(booking: BookingDoc, privacy: RoomPrivacy): PublicBooking {
  const full = privacy === "full";
  return {
    start: booking.start.toMillis(),
    end: booking.end.toMillis(),
    title: full && booking.title ? booking.title : null,
    organizer: privacy === "busy" ? null : booking.organizer.name,
    checkedIn: booking.checkedInAt !== null,
    checkInDeadline: booking.checkInDeadline?.toMillis() ?? null,
    agenda: full && booking.agenda?.showOnDisplay ? booking.agenda.items.map((item) => item.title) : [],
  };
}

const spanOf = (booking: PublicBooking) => ({
  start: booking.start,
  end: booking.end,
  checkInDeadline: booking.checkInDeadline,
  checkedIn: booking.checkedIn,
});

/**
 * The room's status from `from` onwards, as stretches that each start where
 * something changes: a meeting starting or ending, or a check-in deadline.
 */
export function buildTimeline(bookings: PublicBooking[], from: number): RoomTimelineEntry[] {
  const spans = bookings.map(spanOf);
  const boundaries = new Set<number>([from]);
  for (const span of spans) {
    for (const at of [span.start, span.end, span.checkInDeadline]) {
      if (at !== null && at > from) boundaries.add(at);
    }
  }
  const entries: RoomTimelineEntry[] = [];
  for (const at of [...boundaries].sort((a, b) => a - b)) {
    const state = roomStateAt(spans, at);
    const entry: RoomTimelineEntry = {
      from: at,
      status: state.status,
      until: state.until,
      current: state.current ? spans.indexOf(state.current) : null,
      next: state.next ? spans.indexOf(state.next) : null,
    };
    const last = entries.at(-1);
    const unchanged =
      last &&
      last.status === entry.status &&
      last.until === entry.until &&
      last.current === entry.current &&
      last.next === entry.next;
    if (!unchanged) entries.push(entry);
  }
  return entries;
}

/**
 * What a door display shows: from an hour ago until at least 24 hours ahead
 * and the end of today in the office.
 */
export function displayWindow(timeZone: string, now: number): { start: number; end: number } {
  return {
    start: now - HOUR,
    end: Math.max(now + 24 * HOUR, zonedDayBounds(timeZone, now).end),
  };
}

/**
 * Seconds until a display should fetch again even if nothing is booked: the
 * QR code's daily token changes at midnight UTC, and the window moves on.
 */
export function refreshAfterSeconds(now: number): number {
  const nextUtcMidnight = (Math.floor(now / (24 * HOUR)) + 1) * 24 * HOUR;
  return Math.ceil((Math.min(nextUtcMidnight, now + 6 * HOUR) - now) / 1000);
}

export type DisplayPayloadInput = {
  office: OfficeDoc;
  room: RoomDoc;
  /** The room's confirmed bookings that overlap the window, in start order. */
  bookings: BookingDoc[];
  actionUrl: string;
  now: number;
};

export function toDisplayPayload(input: DisplayPayloadInput): RoomDisplayPayload {
  const { office, room, now } = input;
  const window = displayWindow(office.timeZone, now);
  const bookings = input.bookings.map((booking) => toPublicBooking(booking, room.privacy));
  return {
    v: 1,
    generatedAt: now,
    room: {
      name: room.name,
      timeZone: office.timeZone,
      capacity: room.capacity,
      checkInRequired: room.checkIn.required,
    },
    window,
    bookings,
    timeline: buildTimeline(bookings, window.start),
    actionUrl: input.actionUrl,
    refreshAfterSeconds: refreshAfterSeconds(now),
  };
}

/**
 * Made-up bookings around `now`, for the `bdk_demo` key: lets Blotch's widget
 * studio and catalog show a working preview without a real room.
 */
export function demoDisplayPayload(appUrl: string, now: number): RoomDisplayPayload {
  const base = Math.floor(now / (30 * MINUTE)) * 30 * MINUTE;
  const at = (minutes: number) => base + minutes * MINUTE;
  const bookings: PublicBooking[] = [
    {
      start: at(-30),
      end: at(30),
      title: "Design review",
      organizer: "Alex Kim",
      checkedIn: true,
      checkInDeadline: null,
      agenda: ["New sign-up flow", "Empty states", "Dark mode colors"],
    },
    { start: at(60), end: at(90), title: "1:1", organizer: "Sam Lee", checkedIn: false, checkInDeadline: at(70), agenda: [] },
    {
      start: at(150),
      end: at(240),
      title: "Sprint planning",
      organizer: "Jamie Smith",
      checkedIn: false,
      checkInDeadline: null,
      agenda: [],
    },
  ];
  const window = displayWindow("UTC", now);
  return {
    v: 1,
    generatedAt: now,
    room: { name: "Demo room", timeZone: "UTC", capacity: 8, checkInRequired: false },
    window,
    bookings,
    timeline: buildTimeline(bookings, window.start),
    actionUrl: appUrl,
    refreshAfterSeconds: refreshAfterSeconds(now),
  };
}
