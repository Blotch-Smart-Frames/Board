import {
  addDays,
  dayKeyBounds,
  roomStateAt,
  zonedParts,
  type Booking,
  type BookingSpan,
  type RoomState,
} from '../../../shared/types/board';

/** A booking with the times `roomStateAt` works from. */
export type BookingSlot = BookingSpan & { booking: Booking };

export type RoomStatusTone = RoomState['status'];
export type RoomStatus = { tone: RoomStatusTone; label: string };

/** Formats instants as wall-clock times in one zone. */
export type TimeFormatter = (instant: number) => string;

/** Bookings never run longer than this, so a day's query looks back this far for ones still on. */
export const LOOK_BACK_MS = 12 * 60 * 60_000;

/**
 * "9:30 AM" (or "09:30", by locale) in `timeZone`. Newer ICU puts a narrow
 * no-break space before AM/PM; a plain space reads the same and is easier to test.
 */
export function timeFormatter(locale: string, timeZone: string): TimeFormatter {
  const format = new Intl.DateTimeFormat(locale, { timeZone, hour: 'numeric', minute: '2-digit' });
  return (instant) => format.format(instant).replace(/ /g, ' ');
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

/** Latest start the form suggests, so a 30-minute default still ends the same day. */
const LAST_SUGGESTED_START = 23 * 60 + 15;
const MORNING = 9 * 60;

/**
 * A half-hour slot to start the booking form with: from the next quarter hour
 * when booking today, or 9:00 AM on another day. Late at night, when that half
 * hour would run past midnight, it's 9:00 AM the next day rather than a time
 * that has already gone.
 */
export function suggestedSlot(
  dayKey: string,
  today: string,
  now: number,
  timeZone: string,
): BookingSlotDraft {
  let date = dayKey;
  let start = MORNING;
  if (dayKey === today) {
    const { hour, minute } = zonedParts(timeZone, now);
    const next = Math.ceil((hour * 60 + minute) / 15) * 15;
    if (next <= LAST_SUGGESTED_START) start = next;
    else date = addDays(dayKey, 1);
  }
  return { date, start: hhmm(start), end: hhmm(start + 30) };
}
