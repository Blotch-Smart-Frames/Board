import { MAX_BOOKING_MINUTES, dayKeyAt } from '../../../shared/types/board';
import {
  DAY_MINUTES,
  formatDuration,
  instantAt,
  minutesIntoDay,
  type TimeFormatter,
} from './room-time';

/** A time the booking form offers in its list, as an instant, with how it reads. */
export type TimeOption = {
  instant: number;
  label: string;
  /** How long the meeting would be, for an end time; null for a start. */
  duration: string | null;
};

const MINUTE = 60_000;
/** The step between the times the form lists. */
export const TIME_STEP_MINUTES = 15;

/**
 * The instants in ascending order, each once. On the night the clocks go
 * forward, the skipped hour's quarter hours name the same instants as the
 * hour after it.
 */
function ascending(instants: number[]): number[] {
  return [...new Set(instants)].sort((a, b) => a - b);
}

/**
 * The quarter hours of `dayKey` on the office's clock, to start a meeting at,
 * with `current` among them when it's on that day but off the quarter hours,
 * as a booking made at the door is.
 */
export function startTimeOptions(
  dayKey: string,
  timeZone: string,
  current: number,
  format: TimeFormatter,
): TimeOption[] {
  const instants: number[] = [];
  for (let minutes = 0; minutes < DAY_MINUTES; minutes += TIME_STEP_MINUTES) {
    instants.push(instantAt(dayKey, minutes, timeZone));
  }
  if (dayKeyAt(timeZone, current) === dayKey) instants.push(current);
  return ascending(instants).map((instant) => ({
    instant,
    label: format(instant),
    duration: null,
  }));
}

/**
 * The quarter hours after `start` that a meeting can end at, up to the
 * longest booking, each with how long the meeting would be. Times past
 * midnight are the next day's. `current` is among them when it's a possible
 * end off the quarter hours.
 */
export function endTimeOptions(
  start: number,
  timeZone: string,
  current: number,
  format: TimeFormatter,
): TimeOption[] {
  const day = dayKeyAt(timeZone, start);
  const latest = start + MAX_BOOKING_MINUTES * MINUTE;
  const first =
    Math.floor(minutesIntoDay(day, start, timeZone) / TIME_STEP_MINUTES) * TIME_STEP_MINUTES;
  const instants: number[] = [];
  for (let minutes = first; ; minutes += TIME_STEP_MINUTES) {
    const instant = instantAt(day, minutes, timeZone);
    if (instant > latest) break;
    if (instant > start) instants.push(instant);
  }
  if (current > start && current <= latest) instants.push(current);
  return ascending(instants).map((instant) => ({
    instant,
    label: format(instant),
    duration: formatDuration(start, instant),
  }));
}

/**
 * Minutes past midnight for a time typed by hand, or null when it isn't one:
 * "9", "930", "0930", "9:30", "9.30", "21:30", "9pm", "9:30 a.m.".
 */
export function parseClock(text: string): number | null {
  const typed = text.trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, '');
  const match = /^(\d{1,2})(?::?(\d{2}))?(am|pm|a|p)?$/.exec(typed);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] === undefined ? 0 : Number(match[2]);
  const meridiem = match[3]?.[0];
  if (minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem === 'p' ? 12 : 0);
  } else if (hour > 23) {
    return null;
  }
  return hour * 60 + minute;
}
