/**
 * Dates relative to today, as the app reckons days: in the browser's time zone, which is the
 * machine's, as the suite's own is.
 */

export const DAY_MS = 86_400_000;

/**
 * Midnight at the start of the day `days` from today.
 */
export function startOfDayFromToday(days: number): Date {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return date;
}

/**
 * The last millisecond of the day `days` from today.
 */
export function endOfDayFromToday(days: number): Date {
  const date = startOfDayFromToday(days);
  date.setHours(23, 59, 59, 999);
  return date;
}

/**
 * `date` as the app writes a sprint's dates, such as "Mar 4, 2027".
 */
export function longDate(date: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

/**
 * `date` as the timeline writes a sprint's dates, such as "Mar 4".
 */
export function shortDate(date: Date): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(date);
}
