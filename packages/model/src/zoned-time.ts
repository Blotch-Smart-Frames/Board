/**
 * Wall-clock maths in an IANA time zone, using only `Intl`, so the client and
 * the functions agree on where an office's day starts and ends, through
 * daylight-saving changes included.
 *
 * Instants are epoch milliseconds. A "day key" is a calendar date in the
 * zone, written `YYYY-MM-DD`.
 */

export type ZonedDateTime = {
  year: number;
  /** 1–12. */
  month: number;
  day: number;
  hour: number;
  minute: number;
};

export type DayBounds = { start: number; end: number };

const DAY_MS = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The wall-clock date and time at `instant` in `timeZone`. */
export function zonedParts(timeZone: string, instant: number): ZonedDateTime & { second: number } {
  const values: Record<string, number> = {};
  for (const part of formatterFor(timeZone).formatToParts(new Date(instant))) {
    if (part.type !== 'literal') values[part.type] = Number(part.value);
  }
  return {
    year: values['year'] as number,
    month: values['month'] as number,
    day: values['day'] as number,
    hour: values['hour'] as number,
    minute: values['minute'] as number,
    second: values['second'] as number,
  };
}

/** How far `timeZone` is ahead of UTC at `instant`, in milliseconds. */
function offsetAt(timeZone: string, instant: number): number {
  const parts = zonedParts(timeZone, instant);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * The instant a wall-clock time in `timeZone` happens. A time skipped when the
 * clocks go forward moves forward by the same amount (01:30 becomes 02:30),
 * and a time that happens twice when they go back resolves to the later one.
 */
export function zonedTimeToUtc(time: ZonedDateTime, timeZone: string): number {
  const asUtc = Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute);
  // The zone's offsets a day either side: the same on most days, different on a
  // day the clocks change. Each gives a candidate instant, which is right when
  // the zone really has that offset at it.
  const [before, after] = [asUtc - DAY_MS, asUtc + DAY_MS].map(
    (instant) => asUtc - offsetAt(timeZone, instant),
  ) as [number, number];
  const real = [before, after].filter((instant) => asUtc - offsetAt(timeZone, instant) === instant);
  // Neither is right for a skipped time, and the offset from before the change
  // moves it on by the change.
  return real.length > 0 ? Math.max(...real) : before;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** The calendar date at `instant` in `timeZone`, as `YYYY-MM-DD`. */
export function dayKeyAt(timeZone: string, instant: number): string {
  const { year, month, day } = zonedParts(timeZone, instant);
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** Reads a `YYYY-MM-DD` day key, or returns null when it isn't one. */
export function parseDayKey(key: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? { year, month, day }
    : null;
}

/** The day key `days` days after (or before, when negative) `key`. */
export function addDays(key: string, days: number): string {
  const { year, month, day } = parseDayKey(key) ?? invalidDayKey(key);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** When the day `key` starts and ends in `timeZone`. Not always 24 hours apart. */
export function dayKeyBounds(key: string, timeZone: string): DayBounds {
  const start = parseDayKey(key) ?? invalidDayKey(key);
  const next = parseDayKey(addDays(key, 1)) as { year: number; month: number; day: number };
  return {
    start: zonedTimeToUtc({ ...start, hour: 0, minute: 0 }, timeZone),
    end: zonedTimeToUtc({ ...next, hour: 0, minute: 0 }, timeZone),
  };
}

/** When the day containing `instant` starts and ends in `timeZone`. */
export function zonedDayBounds(timeZone: string, instant: number): DayBounds {
  return dayKeyBounds(dayKeyAt(timeZone, instant), timeZone);
}

function invalidDayKey(key: string): never {
  throw new Error(`Not a YYYY-MM-DD date: ${key}`);
}
