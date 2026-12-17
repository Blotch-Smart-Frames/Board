/**
 * How a room's calendar answers a mouse: what a click books shows before the click, a press sinks
 * in, a slot dragged out stops at the meeting after it, a drag held at the bottom scrolls the
 * calendar on, and a booking moves and stretches by dragging, with grips and cursors that say what
 * a drag will do. Someone who can't change a booking gets no grips on it and can't drag it.
 *
 * And how it answers a finger: a swipe scrolls it, a tap books as a click does, and a finger held
 * still picks up a slot or a booking to drag, holding the calendar still while it does.
 *
 * The checks read the styles the browser computes, so they hold the app's CSS to what it promises.
 * Each office keeps a time zone in which it is mid-morning, so the times used fall on its today.
 */
import { type APIRequestContext, type Locator, type Page } from "@playwright/test";

import { bookRoom, type RoomRef, seedOffice } from "../emulator/seed-office";
import { addToOrganization } from "../emulator/seed-organization";
import { expect, test } from "../fixtures/test-fixtures";
import { getDialog } from "../fixtures/util";
import {
  calendarBlock,
  clockTime,
  midMorningTimeZone,
  millis,
  minutesIntoToday,
  MINUTE,
  officeBookings,
  openRoom,
  quarterHourFromNow,
  todayLabel,
} from "./rooms-helpers";

/** An hour on the calendar is 48px tall. */
const PX_PER_MINUTE = 0.8;

/** How close to the calendar's top or bottom a drag has to be to scroll it. */
const EDGE_PX = 40;

/**
 * Today's column on a room's calendar, and where a time today is on it: relative to the column, for
 * Playwright's `position`, or on the page, for `page.mouse`, measured afresh as the calendar scrolls.
 */
function today(page: Page, timeZone: string) {
  const column = page.getByRole("group", { name: todayLabel(timeZone) });
  const at = (instant: number) => ({
    x: 40,
    y: minutesIntoToday(instant, timeZone) * PX_PER_MINUTE,
  });
  return {
    column,
    at,
    async onPage(instant: number) {
      const box = (await column.boundingBox())!;
      const point = at(instant);
      return { x: box.x + point.x, y: box.y + point.y };
    },
  };
}

/**
 * A style the browser computes for the element, such as `cursor` or `opacity`.
 */
function computed(locator: Locator, property: string): Promise<string> {
  return locator.evaluate(
    (element, name) => getComputedStyle(element).getPropertyValue(name),
    property,
  );
}

/**
 * The office's one booking's start and end as the functions stored them, or null before there's one.
 */
async function storedTimes(request: APIRequestContext, officeId: string) {
  const [booking] = await officeBookings(request, officeId);
  return booking ? [millis(booking.data.start), millis(booking.data.end)] : null;
}

/**
 * Waits for the page to draw a few frames, long enough for anything running on them to show.
 */
function frames(page: Page): Promise<void> {
  return page.evaluate(async () => {
    for (let frame = 0; frame < 5; frame++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });
}

type Point = { x: number; y: number };

/**
 * A finger on the page. Playwright can only tap, so holding a finger down and moving it goes
 * through Chromium's DevTools protocol, which sends the touches as a screen would.
 */
async function finger(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", at?: Point) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [at] : [] });
  return {
    down: (at: Point) => send("touchStart", at),
    async move(from: Point, to: Point, steps = 8) {
      for (let step = 1; step <= steps; step++) {
        await send("touchMove", {
          x: from.x + ((to.x - from.x) * step) / steps,
          y: from.y + ((to.y - from.y) * step) / steps,
        });
      }
    },
    up: () => send("touchEnd"),
  };
}

test.describe("Room calendar", () => {
  test("shows what a click books under the mouse, only where something can be booked", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, { timeZone });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    const meeting = quarterHourFromNow(180);
    await bookRoom(request, testUser, room, {
      title: "Planning",
      start: meeting,
      end: meeting + 60 * MINUTE,
    });
    await openRoom(page, office.officeId, room.roomId);
    await expect(calendarBlock(page, "Planning")).toBeVisible();
    const { column, at } = today(page, timeZone);
    const ghost = column.locator("[data-slot-ghost]");

    // The half hour from the quarter hour under the mouse, and a hand to click it with.
    const free = quarterHourFromNow(60);
    await column.hover({ position: at(free + 7 * MINUTE) });
    await expect(ghost).toHaveText(clockTime(free, timeZone));
    expect((await ghost.boundingBox())!.height).toBeCloseTo(30 * PX_PER_MINUTE, 0);
    expect(await computed(column, "cursor")).toBe("pointer");

    // Just before the meeting, cut short where it starts.
    await column.hover({ position: at(meeting - 10 * MINUTE) });
    await expect(ghost).toHaveText(clockTime(meeting - 15 * MINUTE, timeZone));
    expect((await ghost.boundingBox())!.height).toBeCloseTo(15 * PX_PER_MINUTE, 0);

    // Nothing in the past, and nothing on the meeting.
    await column.hover({ position: at(Date.now() - 60 * MINUTE) });
    await expect(ghost).toHaveCount(0);
    expect(await computed(column, "cursor")).not.toBe("pointer");
    await calendarBlock(page, "Planning").hover();
    await expect(ghost).toHaveCount(0);

    // A click in the past books nothing.
    await column.click({ position: at(Date.now() - 60 * MINUTE) });
    await frames(page);
    await expect(getDialog(page)).toHaveCount(0);
  });

  test("sinks a slot in while it's pressed, and only tints it when motion is reduced", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, { timeZone });
    await openRoom(page, office.officeId, office.rooms[0]!.roomId);
    const { column, at } = today(page, timeZone);
    const ghost = column.locator("[data-slot-ghost]");
    const free = quarterHourFromNow(60);

    await column.hover({ position: at(free + 7 * MINUTE) });
    await expect(ghost).toBeVisible();
    const resting = await computed(ghost, "background-color");
    expect(await computed(ghost, "scale")).toBe("none");
    await page.mouse.down();
    await expect.poll(() => computed(ghost, "scale")).toMatch(/^0\.98( 0\.98)?$/);
    expect(await computed(ghost, "background-color")).not.toBe(resting);
    // Escape lets go of it, and books nothing.
    await page.keyboard.press("Escape");
    await expect(ghost).toHaveCount(0);
    await page.mouse.up();
    await frames(page);
    await expect(getDialog(page)).toHaveCount(0);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await column.hover({ position: at(free + 37 * MINUTE) });
    await expect(ghost).toHaveText(clockTime(free + 30 * MINUTE, timeZone));
    await page.mouse.down();
    await expect.poll(() => computed(ghost, "background-color")).not.toBe(resting);
    expect(await computed(ghost, "scale")).toBe("none");
    await page.keyboard.press("Escape");
    await page.mouse.up();
  });

  test("books the time dragged out, stopping at the next meeting", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, { timeZone });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    const start = quarterHourFromNow(60);
    const meeting = start + 60 * MINUTE;
    await bookRoom(request, testUser, room, {
      title: "Standup",
      start: meeting,
      end: meeting + 30 * MINUTE,
    });
    await openRoom(page, office.officeId, room.roomId);
    await expect(calendarBlock(page, "Standup")).toBeVisible();
    const { column, at, onPage } = today(page, timeZone);

    // Pressed, then dragged on into the meeting: the slot stops where the meeting starts, with
    // arrows to stretch it by.
    await column.hover({ position: at(start + 7 * MINUTE) });
    const into = await onPage(meeting + 20 * MINUTE);
    await page.mouse.down();
    await page.mouse.move(into.x, into.y, { steps: 8 });
    const slot = column.locator("[data-new-slot]");
    await expect(slot).toContainText(
      `${clockTime(start, timeZone)} – ${clockTime(meeting, timeZone)}`,
    );
    await expect(slot).toContainText("1 hr");
    expect(await computed(column, "cursor")).toBe("ns-resize");
    await page.mouse.up();

    // Let go, the form opens for exactly that time.
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "Book Focus Room" })).toBeVisible();
    await expect(dialog.getByLabel("Start time", { exact: true })).toHaveValue(
      clockTime(start, timeZone),
    );
    await expect(dialog.getByLabel("End time", { exact: true })).toHaveValue(
      clockTime(meeting, timeZone),
    );
    await dialog.getByLabel("What's it for?").fill("Roadmap review");
    await dialog.getByRole("button", { name: "Book" }).click();
    await expect(dialog).toBeHidden();
    await expect(calendarBlock(page, "Roadmap review")).toBeVisible();
  });

  test("scrolls on while a drag is held at the bottom, to book past what showed", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, { timeZone });
    await openRoom(page, office.officeId, office.rooms[0]!.roomId);
    const { column, at } = today(page, timeZone);
    const region = page.getByRole("region", { name: /^Bookings from/ });
    const scrollTop = () => region.evaluate((element) => element.scrollTop);
    const start = quarterHourFromNow(60);

    await column.hover({ position: at(start + 7 * MINUTE) });
    const box = (await region.boundingBox())!;
    const bottom = Math.min(box.y + box.height, page.viewportSize()!.height);
    const x = (await column.boundingBox())!.x + 40;
    // Minutes into the day at the bottom of the calendar: as far as could be booked without it.
    const bottomMinutes = async () => (bottom - (await column.boundingBox())!.y) / PX_PER_MINUTE;
    const showing = await bottomMinutes();
    const before = await scrollTop();

    // Halfway into the strip at the bottom, the calendar scrolls under the pointer, at half speed:
    // a few frames at a time, even on a busy machine, without running off the end of the day.
    await page.mouse.down();
    await page.mouse.move(x, bottom - EDGE_PX / 2, { steps: 8 });
    await expect
      .poll(scrollTop, { intervals: [50], timeout: 15_000 })
      .toBeGreaterThan(before + 2 * 60 * PX_PER_MINUTE);
    // Out of it, the scrolling stops.
    await page.mouse.move(x, bottom - 2 * EDGE_PX);
    const stopped = await scrollTop();
    await frames(page);
    expect(await scrollTop()).toBe(stopped);

    // Back down to a quarter hour that didn't show before the drag, halfway into it.
    const quarter = Math.floor(((await bottomMinutes()) - 75) / 15) * 15;
    expect(quarter + 15).toBeGreaterThan(showing);
    const end = start + (quarter + 15 - minutesIntoToday(start, timeZone)) * MINUTE;
    await page.mouse.move(x, (await column.boundingBox())!.y + (quarter + 7) * PX_PER_MINUTE, {
      steps: 2,
    });
    await expect(column.locator("[data-new-slot]")).toContainText(
      `${clockTime(start, timeZone)} – ${clockTime(end, timeZone)}`,
    );
    await page.mouse.up();

    const dialog = getDialog(page);
    await expect(dialog.getByLabel("Start time", { exact: true })).toHaveValue(
      clockTime(start, timeZone),
    );
    await expect(dialog.getByLabel("End time", { exact: true })).toHaveValue(
      clockTime(end, timeZone),
    );
  });

  test("moves a booking by dragging it, and stretches it by its edge", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, { timeZone });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    const start = quarterHourFromNow(60);
    await bookRoom(request, testUser, room, {
      title: "Team sync",
      start,
      end: start + 60 * MINUTE,
    });
    await openRoom(page, office.officeId, room.roomId);
    const block = calendarBlock(page, "Team sync");
    const endEdge = block.locator('[data-edge="end"]');
    const grip = endEdge.locator("span");
    const { column } = today(page, timeZone);
    const ghost = column.locator("[data-ghost]");
    const times = (from: number, to: number) =>
      `${clockTime(from, timeZone)} – ${clockTime(to, timeZone)}`;

    // Grips show on its edges under the mouse, and a hand to grab it with.
    await expect(block).toBeVisible();
    expect(await computed(grip, "opacity")).toBe("0");
    await block.hover();
    await expect.poll(() => computed(grip, "opacity")).toBe("0.6");
    expect(await computed(block, "cursor")).toBe("grab");

    // Dragged an hour on, it's grabbed and shows where it's going; Escape calls it off, and the
    // click the release makes doesn't open it.
    const box = (await block.boundingBox())!;
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const anHourOn = middle.y + 60 * PX_PER_MINUTE;
    await page.mouse.move(middle.x, middle.y);
    await page.mouse.down();
    await page.mouse.move(middle.x, anHourOn, { steps: 6 });
    await expect(ghost).toContainText(times(start + 60 * MINUTE, start + 120 * MINUTE));
    await expect(ghost).not.toContainText(" hr");
    expect(await computed(column, "cursor")).toBe("grabbing");
    await page.keyboard.press("Escape");
    await expect(ghost).toHaveCount(0);
    await page.mouse.up();
    await frames(page);
    await expect(block).toContainText(times(start, start + 60 * MINUTE));
    await expect(getDialog(page)).toHaveCount(0);

    // Again, and let go: it moves there, and still doesn't open.
    await page.mouse.move(middle.x, middle.y);
    await page.mouse.down();
    await page.mouse.move(middle.x, anHourOn, { steps: 6 });
    await page.mouse.up();
    await expect(block).toContainText(times(start + 60 * MINUTE, start + 120 * MINUTE));
    await expect
      .poll(() => storedTimes(request, office.officeId))
      .toEqual([start + 60 * MINUTE, start + 120 * MINUTE]);
    await expect(getDialog(page)).toHaveCount(0);

    // Its end pulled half an hour on: arrows to stretch it with, and how long it will be.
    await expect(endEdge).toBeAttached();
    const edgeBox = (await endEdge.boundingBox())!;
    const edge = { x: edgeBox.x + edgeBox.width / 2, y: edgeBox.y + edgeBox.height / 2 };
    await page.mouse.move(edge.x, edge.y);
    await page.mouse.down();
    await page.mouse.move(edge.x, edge.y + 30 * PX_PER_MINUTE, { steps: 4 });
    await expect(ghost).toContainText(times(start + 60 * MINUTE, start + 150 * MINUTE));
    await expect(ghost).toContainText("1 hr 30 min");
    expect(await computed(column, "cursor")).toBe("ns-resize");
    await page.mouse.up();
    await expect
      .poll(() => storedTimes(request, office.officeId))
      .toEqual([start + 60 * MINUTE, start + 150 * MINUTE]);
    await expect(getDialog(page)).toHaveCount(0);
  });

  test("gives someone who can't change a booking no grips on it, and no way to drag it", async ({
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const timeZone = midMorningTimeZone();
    await addToOrganization(request, testUser.uid, teammate.uid);
    const office = await seedOffice(request, testUser.uid, { timeZone });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    const start = quarterHourFromNow(60);
    await bookRoom(request, testUser, room, {
      title: "Board meeting",
      start,
      end: start + 60 * MINUTE,
    });

    const teammatePage = await pageAs(teammate);
    await openRoom(teammatePage, office.officeId, room.roomId);
    const { column } = today(teammatePage, timeZone);
    const block = calendarBlock(teammatePage, "Board meeting");
    await block.hover();
    await expect(column.locator("[data-slot-ghost]")).toHaveCount(0);
    await expect(block.locator("[data-edge]")).toHaveCount(0);
    expect(await computed(block, "cursor")).not.toBe("grab");

    const box = (await block.boundingBox())!;
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await teammatePage.mouse.down();
    await teammatePage.mouse.move(middle.x, middle.y + 60 * PX_PER_MINUTE, { steps: 6 });
    await expect(column.locator("[data-ghost]")).toHaveCount(0);
    await expect(column.locator("[data-new-slot]")).toHaveCount(0);
    await teammatePage.mouse.up();
    await frames(teammatePage);
    await expect(block).toContainText(`${clockTime(start, timeZone)} – `);
    expect(await storedTimes(request, office.officeId)).toEqual([start, start + 60 * MINUTE]);
    await expect(getDialog(teammatePage)).toHaveCount(0);
  });

  test.describe("on a touch screen", () => {
    test.use({ hasTouch: true });
    test.skip(
      ({ browserName }) => browserName !== "chromium",
      "Only Chromium's DevTools protocol can hold a finger down and move it",
    );

    test("books a tap, drags out a slot and moves a booking once held, and scrolls under a swipe", async ({
      authenticatedPage: page,
      request,
      testUser,
    }) => {
      const timeZone = midMorningTimeZone();
      const office = await seedOffice(request, testUser.uid, { timeZone });
      await openRoom(page, office.officeId, office.rooms[0]!.roomId);
      const { column, onPage } = today(page, timeZone);
      const region = page.getByRole("region", { name: /^Bookings from/ });
      const scrollTop = () => region.evaluate((element) => element.scrollTop);
      const touch = await finger(page);
      const dialog = getDialog(page);
      const start = quarterHourFromNow(60);
      const times = (from: number, to: number) =>
        `${clockTime(from, timeZone)} – ${clockTime(to, timeZone)}`;

      // A tap books the half hour tapped, as a click does.
      const tapped = await onPage(start + 7 * MINUTE);
      await page.touchscreen.tap(tapped.x, tapped.y);
      await expect(dialog.getByLabel("Start time", { exact: true })).toHaveValue(
        clockTime(start, timeZone),
      );
      await expect(dialog.getByLabel("End time", { exact: true })).toHaveValue(
        clockTime(start + 30 * MINUTE, timeZone),
      );
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();

      // Held still, a finger picks up the slot under it, then drags it out without scrolling.
      const from = await onPage(start + 7 * MINUTE);
      const to = await onPage(start + 67 * MINUTE);
      const before = await scrollTop();
      await touch.down(from);
      await expect(column.locator("[data-slot-ghost]")).toBeVisible();
      await touch.move(from, to);
      await expect(column.locator("[data-new-slot]")).toContainText(
        times(start, start + 75 * MINUTE),
      );
      await touch.up();
      expect(await scrollTop()).toBe(before);
      // A phone may send no click after a long press: the form opens anyway.
      await expect(dialog.getByLabel("Start time", { exact: true })).toHaveValue(
        clockTime(start, timeZone),
      );
      await expect(dialog.getByLabel("End time", { exact: true })).toHaveValue(
        clockTime(start + 75 * MINUTE, timeZone),
      );
      await dialog.getByLabel("What's it for?").fill("Huddle");
      await dialog.getByRole("button", { name: "Book" }).click();
      await expect(dialog).toBeHidden();
      const block = calendarBlock(page, "Huddle");
      await expect(block).toBeVisible();

      // Held, the booking lifts; dragged, it moves.
      const box = (await block.boundingBox())!;
      const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await touch.down(middle);
      await expect.poll(() => computed(block, "scale")).not.toBe("none");
      await touch.move(middle, { x: middle.x, y: middle.y + 60 * PX_PER_MINUTE });
      await expect(column.locator("[data-ghost]")).toContainText(
        times(start + 60 * MINUTE, start + 135 * MINUTE),
      );
      await touch.up();
      await expect
        .poll(() => storedTimes(request, office.officeId))
        .toEqual([start + 60 * MINUTE, start + 135 * MINUTE]);
      await expect(dialog).toHaveCount(0);

      // A swipe scrolls the calendar, and books nothing.
      const swipeFrom = await onPage(start + 7 * MINUTE);
      const scrolled = await scrollTop();
      await touch.down(swipeFrom);
      await touch.move(swipeFrom, { x: swipeFrom.x, y: swipeFrom.y - 200 });
      await touch.up();
      await expect.poll(scrollTop).toBeGreaterThan(scrolled + 100);
      await expect(column.locator("[data-new-slot]")).toHaveCount(0);
      await expect(dialog).toHaveCount(0);
    });
  });
});
