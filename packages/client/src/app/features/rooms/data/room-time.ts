import {
  addDays,
  dayKeyAt,
  dayKeyBounds,
  parseDayKey,
  roomStateAt,
  zonedParts,
  zonedTimeToUtc,
  type Booking,
  type BookingSpan,
  type RoomState,
} from '../../../shared/types/board';

/** A booking with the times `roomStateAt` works from. */
export type BookingSlot = BookingSpan & { booking: Booking };

/** A room's state, or `unknown` when its bookings couldn't be read. */
export type RoomStatusTone = RoomState['status'] | 'unknown';
export type RoomStatus = { tone: RoomStatusTone; label: string };

/** Shown in place of a status when the room's bookings couldn't be read, so it never looks free. */
export const STATUS_UNAVAILABLE: RoomStatus = { tone: 'unknown', label: 'Status unavailable' };

/** Formats instants as wall-clock times in one zone. */
export type TimeFormatter = (instant: number) => string;

/** Bookings never run longer than this, so a day's query looks back this far for ones still on. */
export const LOOK_BACK_MS = 12 * 60 * 60_000;

/** Minutes on a wall clock from one midnight to the next. */
export const DAY_MINUTES = 24 * 60;

/** The Monday of the week `dayKey` is in, as `YYYY-MM-DD`. */
export function weekStartKey(dayKey: string): string {
  const weekday = new Date(`${dayKey}T00:00:00Z`).getUTCDay();
  return addDays(dayKey, -((weekday + 6) % 7));
}

/** The `count` days from `first` on, as `YYYY-MM-DD`. */
export function dayKeysFrom(first: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => addDays(first, index));
}

/** Whole days from `from` to `to`, both `YYYY-MM-DD`; negative when `to` comes first. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * How far into `dayKey` the wall clock in `timeZone` is at `instant`, in
 * minutes: 0 at the day's start, {@link DAY_MINUTES} at its end, and held to
 * those for instants on other days.
 */
export function minutesIntoDay(dayKey: string, instant: number, timeZone: string): number {
  const { start, end } = dayKeyBounds(dayKey, timeZone);
  if (instant <= start) return 0;
  if (instant >= end) return DAY_MINUTES;
  const { hour, minute } = zonedParts(timeZone, instant);
  return hour * 60 + minute;
}

/**
 * When the wall clock in `timeZone` shows `minutes` past midnight on
 * `dayKey`. Past a day's worth, or below zero, it runs into the days after or before.
 */
export function instantAt(dayKey: string, minutes: number, timeZone: string): number {
  const days = Math.floor(minutes / DAY_MINUTES);
  const rest = minutes - days * DAY_MINUTES;
  const day = parseDayKey(addDays(dayKey, days)) as { year: number; month: number; day: number };
  return zonedTimeToUtc({ ...day, hour: Math.floor(rest / 60), minute: rest % 60 }, timeZone);
}

/**
 * "9:30 AM" (or "09:30", by locale) in `timeZone`. Newer ICU puts a narrow
 * no-break space before AM/PM; a plain space reads the same and is easier to test.
 */
export function timeFormatter(locale: string, timeZone: string): TimeFormatter {
  const format = new Intl.DateTimeFormat(locale, { timeZone, hour: 'numeric', minute: '2-digit' });
  return (instant) => format.format(instant).replace(/ /g, ' ');
}

/**
 * "Oct 12 – 18, 2026" for the days from `first` to `last`, both `YYYY-MM-DD`.
 * ICU puts thin spaces around the dash; plain ones read the same.
 */
export function formatDayRange(
  locale: string,
  timeZone: string,
  first: string,
  last: string,
): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
    .formatRange(dayKeyBounds(first, timeZone).start, dayKeyBounds(last, timeZone).start)
    .replace(/[\u2009\u202f]/g, ' ');
}

/** Each hour of the day as a calendar's gutter names it: "9 AM", or "09" in 24-hour locales. */
export function hourLabels(locale: string): string[] {
  const format = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', hour: 'numeric' });
  return Array.from({ length: 24 }, (_, hour) =>
    format.format(Date.UTC(2026, 0, 1, hour)).replace(/ /g, ' '),
  );
}

/** How long a meeting from `start` to `end` (epoch milliseconds) lasts: "45 min", "1 hr" or "1 hr 30 min". */
export function formatDuration(start: number, end: number): string {
  const minutes = Math.round((end - start) / 60_000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} hr` : `${hours} hr ${rest} min`;
}

/** The short weekday and the day of the month, "Mon" and "12", for a calendar's column. */
export function dayHeading(
  locale: string,
  timeZone: string,
  dayKey: string,
): { weekday: string; date: string } {
  const at = dayKeyBounds(dayKey, timeZone).start;
  return {
    weekday: new Intl.DateTimeFormat(locale, { timeZone, weekday: 'short' }).format(at),
    date: new Intl.DateTimeFormat(locale, { timeZone, day: 'numeric' }).format(at),
  };
}

/** "Tuesday, October 13" for a `YYYY-MM-DD` day in `timeZone`. */
export function formatDay(locale: string, timeZone: string, dayKey: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(dayKeyBounds(dayKey, timeZone).start);
}

/** The confirmed bookings, as slots for `roomStateAt`. */
export function toSlots(bookings: readonly Booking[]): BookingSlot[] {
  return bookings
    .filter((booking) => booking.status === 'confirmed')
    .map((booking) => ({
      start: booking.start.toMillis(),
      end: booking.end.toMillis(),
      checkInDeadline: booking.checkInDeadline?.toMillis() ?? null,
      checkedIn: booking.checkedInAt !== null,
      booking,
    }));
}

/** A short status for a room card: "Free until 2:00 PM", "Busy until 3:30 PM"… */
export function describeRoomState(state: RoomState, time: TimeFormatter): RoomStatus {
  switch (state.status) {
    case 'free':
      return {
        tone: 'free',
        label:
          state.until === null ? 'Free for the rest of today' : `Free until ${time(state.until)}`,
      };
    case 'busy':
      return { tone: 'busy', label: `Busy until ${time(state.until)}` };
    case 'check-in':
      return { tone: 'check-in', label: `Check in by ${time(state.until)}` };
  }
}

/** Each room's status at `at`, from the office's bookings. */
export function roomStatuses(
  roomIds: readonly string[],
  bookings: readonly Booking[],
  at: number,
  time: TimeFormatter,
): Map<string, RoomStatus> {
  const slots = toSlots(bookings);
  return new Map(
    roomIds.map((roomId) => [
      roomId,
      describeRoomState(
        roomStateAt(
          slots.filter((slot) => slot.booking.roomId === roomId),
          at,
        ),
        time,
      ),
    ]),
  );
}

/** A day and a start and end time, as the booking form holds them. */
export type BookingSlotDraft = { date: string; start: string; end: string };

const pad = (value: number) => String(value).padStart(2, '0');
const hhmm = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/**
 * A booking's times as the form holds them: the day it starts, and the times
 * on the wall clock in `timeZone`. A booking that runs past midnight shows
 * the time it ends the next day, as the form reads an end that isn't after
 * the start.
 */
export function slotDraft(start: number, end: number, timeZone: string): BookingSlotDraft {
  const clock = (instant: number) => {
    const { hour, minute } = zonedParts(timeZone, instant);
    return hhmm(hour * 60 + minute);
  };
  return { date: dayKeyAt(timeZone, start), start: clock(start), end: clock(end) };
}

/**
 * A draft's times as instants. An end that isn't after the start is the next
 * day's, as for a booking that runs past midnight.
 */
export function draftSpan(
  draft: BookingSlotDraft,
  timeZone: string,
): { start: number; end: number } {
  const minutes = (time: string) => {
    const [hour, minute] = time.split(':').map(Number) as [number, number];
    return hour * 60 + minute;
  };
  const start = instantAt(draft.date, minutes(draft.start), timeZone);
  const end = instantAt(draft.date, minutes(draft.end), timeZone);
  return {
    start,
    end: end > start ? end : instantAt(addDays(draft.date, 1), minutes(draft.end), timeZone),
  };
}

/** Latest start the form suggests, so a 30-minute default still ends the same day. */
const LAST_SUGGESTED_START = 23 * 60 + 15;
const MORNING = 9 * 60;
const SLOT_MINUTES = 30;

/**
 * A half-hour slot to start the booking form with: from the next quarter hour
 * when booking today, or 9:00 AM on another day, moved past the room's
 * `bookings` so it starts free. Late at night, when that half hour would run
 * past midnight, it's 9:00 AM the next day rather than a time that has
 * already gone.
 */
export function suggestedSlot(
  dayKey: string,
  today: string,
  now: number,
  timeZone: string,
  bookings: readonly Booking[] = [],
): BookingSlotDraft {
  let date = dayKey;
  let start = MORNING;
  if (dayKey === today) {
    const { hour, minute } = zonedParts(timeZone, now);
    const next = Math.ceil((hour * 60 + minute) / 15) * 15;
    if (next <= LAST_SUGGESTED_START) start = next;
    else date = addDays(dayKey, 1);
  }
  start = freeFrom(date, start, toSlots(bookings), timeZone);
  return { date, start: hhmm(start), end: hhmm(start + SLOT_MINUTES) };
}

/**
 * The first quarter hour from `from` (minutes into `date`) whose half hour
 * misses every booking. `from` itself when the rest of the day is taken: the
 * form then says why it can't be booked.
 */
function freeFrom(
  date: string,
  from: number,
  bookings: readonly BookingSpan[],
  timeZone: string,
): number {
  const at = (minutes: number) => instantAt(date, minutes, timeZone);
  for (let start = from; start <= LAST_SUGGESTED_START;) {
    const [slotStart, slotEnd] = [at(start), at(start + SLOT_MINUTES)];
    const clash = bookings.find((booking) => booking.start < slotEnd && booking.end > slotStart);
    if (!clash) return start;
    if (dayKeyAt(timeZone, clash.end) !== date) break;
    const { hour, minute } = zonedParts(timeZone, clash.end);
    start = Math.max(start + 15, Math.ceil((hour * 60 + minute) / 15) * 15);
  }
  return from;
}
