/**
 * Helpers the meeting room specs share: the office's own clock, press-and-hold buttons, and the
 * bookings the functions write.
 */
import { type Booking } from "@blotch/model";
import { type APIRequestContext, expect, type Locator, type Page } from "@playwright/test";

import { type QueriedDocument, queryDocuments } from "../emulator/firestore";
import { type SeedData } from "../emulator/firestore-value";

export const MINUTE = 60_000;

/**
 * A time zone in which it is mid-morning right now, so a meeting booked from now to a few hours
 * ahead falls on the office's today, whatever the time of day the suite runs at. Offices show and
 * book times in their own zone, so a test that books one of these offices never straddles its
 * midnight.
 *
 * The fixed-offset `Etc/GMT` zones have no daylight saving and cover every whole-hour offset.
 * Their names count the other way round: `Etc/GMT-9` is nine hours ahead of UTC.
 */
export function midMorningTimeZone(now = Date.now()): string {
  const utcHour = new Date(now).getUTCHours();
  let offset = 10 - utcHour;
  if (offset < -12) offset += 24;
  if (offset === 0) return "UTC";
  return offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`;
}

/**
 * A time on the office's wall clock as the app writes it: "1:30 PM" in the browser's English
 * locale, with a plain space where newer ICU puts a narrow one.
 */
export function clockTime(instant: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" })
    .format(instant)
    .replace(/[  ]/g, " ");
}

/**
 * A time on the office's wall clock as a time input takes it: "13:30".
 */
export function inputTime(instant: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(instant);
}

/**
 * Types a time into the booking form's Start time or End time box, as "13:30", and takes it with
 * Enter, as someone typing one would.
 */
export async function enterTime(field: Locator, instant: number, timeZone: string): Promise<void> {
  await field.fill(inputTime(instant, timeZone));
  await field.press("Enter");
}

/**
 * Today in the office, as its column on a room's calendar is named: "Tuesday, October 13".
 */
export function todayLabel(timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(Date.now());
}

/**
 * Minutes from the office's midnight to `instant`, today. An hour on a room's calendar is 48px
 * tall, so a minute is 0.8px down its column.
 */
export function minutesIntoToday(instant: number, timeZone: string): number {
  const [hours, minutes] = inputTime(instant, timeZone).split(":").map(Number) as [number, number];
  return hours * 60 + minutes;
}

/**
 * Opens a room's page, and waits for the status under its name. It comes in with the office's
 * bookings, which can be after the calendar shows, and pushes the calendar down: a pointer put on
 * the calendar before then would press a time other than the one it pointed at. Every room the
 * calendar tests open is free when they do.
 */
export async function openRoom(page: Page, officeId: string, roomId: string): Promise<void> {
  await page.goto(`/rooms/${officeId}/${roomId}`);
  await expect(page.getByText(/Free (until |for the rest of today)/)).toBeVisible();
}

/**
 * A booking's block on a room's calendar, found by its title.
 */
export function calendarBlock(page: Page, title: string): Locator {
  return page.getByRole("button", { name: new RegExp(`^${title}, `) });
}

/**
 * The next quarter hour at least `minutes` from now, as booking times are usually picked.
 */
export function quarterHourFromNow(minutes: number): number {
  const quarter = 15 * MINUTE;
  return Math.ceil((Date.now() + minutes * MINUTE) / quarter) * quarter;
}

/**
 * Presses and holds `button` until `until` is satisfied, the way the app's hold-to-confirm buttons
 * are used: they act only once held for a moment, and a release before then does nothing.
 */
export async function holdUntil(
  page: Page,
  button: Locator,
  until: () => Promise<void>,
): Promise<void> {
  await button.hover();
  await page.mouse.down();
  try {
    await until();
  } finally {
    await page.mouse.up();
  }
}

export type StoredBooking = Omit<SeedData<Booking>, "id">;

/**
 * Every booking in an office, as the functions wrote it.
 */
export function officeBookings(
  request: APIRequestContext,
  officeId: string,
): Promise<QueriedDocument<StoredBooking>[]> {
  return queryDocuments<StoredBooking>(request, "bookings", [], { parent: `offices/${officeId}` });
}

/**
 * Waits for the office's bookings to hold exactly one, and resolves to it.
 */
export async function onlyBooking(
  request: APIRequestContext,
  officeId: string,
): Promise<QueriedDocument<StoredBooking>> {
  let bookings: QueriedDocument<StoredBooking>[] = [];
  await expect
    .poll(async () => {
      bookings = await officeBookings(request, officeId);
      return bookings.length;
    })
    .toBe(1);
  return bookings[0] as QueriedDocument<StoredBooking>;
}

/**
 * The epoch milliseconds a stored timestamp holds, as the emulator's REST API gives it back.
 */
export function millis(value: unknown): number {
  return value instanceof Date ? value.getTime() : Date.parse(String(value));
}
