import { MAX_BOOKING_MINUTES, dayKeyBounds, type Booking } from '../../../shared/types/board';
import { DAY_MINUTES, minutesIntoDay } from '../data/room-time';

/** How tall an hour is on the calendar. */
export const HOUR_PX = 48;
export const PX_PER_MINUTE = HOUR_PX / 60;
/** Drags and clicks land on quarter hours. */
export const SNAP_MINUTES = 15;

const MINUTE = 60_000;

/** A stretch of time, in epoch milliseconds. */
export type TimeSpan = { start: number; end: number };

/** A booking at the times the calendar shows it, which a drag or a change on its way can move. */
export type CalendarSpan = TimeSpan & { booking: Booking };

/**
 * The part of a booking that falls on one day's column, in minutes into that
 * day, with its place among the bookings it overlaps.
 */
export type CalendarSegment = CalendarSpan & {
  /** 0 for the first day on show. */
  column: number;
  top: number;
  bottom: number;
  /** Whether the booking starts, or ends, on this day rather than running over from another. */
  startsHere: boolean;
  endsHere: boolean;
  /** Overlapping bookings sit side by side: this one's place, of how many. */
  lane: number;
  lanes: number;
};

type Placed = Omit<CalendarSegment, 'lane' | 'lanes'>;

/**
 * Cuts `spans` into one segment per day they fall on, and puts overlapping
 * ones side by side. A room's own bookings can't overlap, but meetings from
 * Google Calendar can.
 */
export function layoutSpans(
  spans: readonly CalendarSpan[],
  days: readonly string[],
  timeZone: string,
): CalendarSegment[] {
  return days.flatMap((day, column) => {
    const bounds = dayKeyBounds(day, timeZone);
    const placed = spans
      .filter((span) => span.start < bounds.end && span.end > bounds.start)
      .map((span): Placed => {
        const top = minutesIntoDay(day, span.start, timeZone);
        const bottom = minutesIntoDay(day, span.end, timeZone);
        // In the hour the clocks go back over, a later instant can show an
        // earlier wall time: such a booking hangs below its top for as long as it lasts.
        const minutes =
          (Math.min(span.end, bounds.end) - Math.max(span.start, bounds.start)) / MINUTE;
        return {
          ...span,
          column,
          top,
          bottom: bottom > top ? bottom : Math.min(top + minutes, DAY_MINUTES),
          startsHere: span.start >= bounds.start,
          endsHere: span.end <= bounds.end,
        };
      })
      .sort((a, b) => a.top - b.top || b.bottom - a.bottom);
    return inLanes(placed);
  });
}

/** Gives each segment the first lane that's free by its top, sharing the count within each run of overlaps. */
function inLanes(placed: readonly Placed[]): CalendarSegment[] {
  const out: CalendarSegment[] = [];
  let run: (Placed & { lane: number })[] = [];
  let laneEnds: number[] = [];
  let runEnd = -1;
  const flush = () => {
    out.push(...run.map((segment) => ({ ...segment, lanes: laneEnds.length })));
    run = [];
    laneEnds = [];
  };
  for (const segment of placed) {
    if (segment.top >= runEnd) flush();
    let lane = laneEnds.findIndex((end) => end <= segment.top);
    if (lane === -1) lane = laneEnds.push(segment.bottom) - 1;
    else laneEnds[lane] = segment.bottom;
    run.push({ ...segment, lane });
    runEnd = Math.max(runEnd, segment.bottom);
  }
  flush();
  return out;
}

/**
 * The free time around `instant` within `within`: from the end of the last
 * of `taken` before it to the start of the first after it. Null when one of
 * `taken` covers `instant`, or it's outside `within`.
 */
export function freeTimeAround(
  instant: number,
  taken: readonly TimeSpan[],
  within: TimeSpan,
): TimeSpan | null {
  if (instant < within.start || instant >= within.end) return null;
  let { start, end } = within;
  for (const span of taken) {
    if (span.start <= instant && instant < span.end) return null;
    if (span.end <= instant) start = Math.max(start, span.end);
    else end = Math.min(end, span.start);
  }
  return { start, end };
}

/**
 * Why `booking` can't take the times in `span`, or null when it can: the
 * checks the server makes, so a drag shows it won't work before it's let go.
 */
export function spanProblem(
  span: { start: number; end: number },
  booking: Booking,
  bookings: readonly Booking[],
  now: number,
): string | null {
  if (span.end - span.start > MAX_BOOKING_MINUTES * MINUTE) {
    return `A booking can be at most ${MAX_BOOKING_MINUTES / 60} hours long.`;
  }
  // A meeting under way keeps its start, so only its end has to be still to come.
  const started = booking.start.toMillis() <= now;
  if (started ? span.end <= now : span.start < now) return 'That time has already passed.';
  const clash = bookings.some(
    (other) =>
      other.id !== booking.id &&
      other.status === 'confirmed' &&
      other.start.toMillis() < span.end &&
      other.end.toMillis() > span.start,
  );
  return clash ? 'The room is already booked for part of that time.' : null;
}
