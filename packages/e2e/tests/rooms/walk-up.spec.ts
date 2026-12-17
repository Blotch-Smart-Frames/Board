/**
 * The page behind a room's printed QR code, for people standing at the door: what's on now and
 * later today, as much of it as the room's privacy setting allows, and buttons to book the room on
 * the spot, check in, and extend or end a meeting booked there. It works without signing in, for
 * rooms that allow that, and asks for a sign-in for rooms kept to the office's members.
 *
 * The link carries a token, which the page keeps for the visit and takes out of the address bar.
 * A link without one, or with one that no longer matches the room, opens nothing, and replacing the
 * room's QR code from its door dialog retires every link printed before.
 */
import { type Room } from "@blotch/model";
import { type Browser, type Page } from "@playwright/test";

import { readDocument } from "../emulator/firestore";
import {
  bookRoom,
  getDoorLink,
  resetRateLimits,
  type RoomRef,
  seedOffice,
} from "../emulator/seed-office";
import { guardEgress } from "../fixtures/egress";
import { expect, test } from "../fixtures/test-fixtures";
import { getDialog } from "../fixtures/util";
import {
  clockTime,
  holdUntil,
  midMorningTimeZone,
  millis,
  MINUTE,
  onlyBooking,
  quarterHourFromNow,
} from "./rooms-helpers";

const LINK_EXPIRED = "This link has expired. Scan the code at the room again.";

/**
 * Opens `url` in a browser of its own that nobody has signed in to, as a phone scanning the door's
 * QR code would.
 */
async function openOnAnotherPhone(browser: Browser, baseURL: string | undefined, url: string) {
  const context = await browser.newContext({ baseURL });
  await guardEgress(context);
  const page = await context.newPage();
  await page.goto(url);
  return { page, close: () => context.close() };
}

/**
 * The coloured panel at the top of the page, which says whether the room is free. It announces
 * changes as they come, like the app's notifications, which are the live region with a name.
 */
function statusPanel(page: Page) {
  return page.locator("section[aria-live]:not([aria-label])");
}

test.describe("Booking at the door", () => {
  // Every test's browser calls the walk-up page from the same address, which it limits.
  test.beforeEach(({ request }) => resetRateLimits(request));

  test("shows someone signed out what's on, from the room's printed link", async ({
    page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, {
      timeZone,
      rooms: [{ name: "Focus Room", capacity: 6, floor: "Ground floor", privacy: "organizer" }],
    });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    const start = quarterHourFromNow(120);
    await bookRoom(request, testUser, room, {
      title: "Secret project",
      start,
      end: start + 30 * MINUTE,
    });

    await page.goto(await getDoorLink(request, testUser, room));

    await expect(page.getByRole("heading", { name: "Focus Room", level: 1 })).toBeVisible();
    await expect(page.getByText("Seats 6 · Ground floor")).toBeVisible();
    await expect(statusPanel(page)).toContainText(`Free until ${clockTime(start, timeZone)}`);
    // The room shows who booked it, not what for.
    const later = page.getByRole("region", { name: "Later today" });
    await expect(later).toContainText(testUser.name);
    await expect(later).toContainText(
      `${clockTime(start, timeZone)} – ${clockTime(start + 30 * MINUTE, timeZone)}`,
    );
    await expect(page.getByText("Secret project")).toHaveCount(0);
    // Booking here is kept to the office's members.
    await expect(
      page.getByText("Sign in with your Board account to book this room."),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Book it now" })).toHaveCount(0);

    // The token leaves the address bar, and the page still opens when reloaded.
    await expect(page).not.toHaveURL(/[?&]t=/);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Focus Room", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in with Google" })).toHaveCount(0);
  });

  test("books the room without signing in, then extends and ends the meeting", async ({
    page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, {
      timeZone,
      rooms: [
        {
          name: "Focus Room",
          privacy: "organizer",
          walkUp: { enabled: true, anonymous: true, maxMinutes: 60 },
        },
      ],
    });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    await page.goto(await getDoorLink(request, testUser, room));

    const bookNow = page.getByRole("region", { name: "Book it now" });
    await expect(bookNow.getByRole("button")).toHaveText([
      "15 minutes",
      "30 minutes",
      "45 minutes",
      "60 minutes",
    ]);
    await bookNow.getByLabel("Your name (optional)").fill("Wendy Walk-in");
    await bookNow.getByRole("button", { name: "30 minutes" }).click();

    const { data: booking } = await onlyBooking(request, office.officeId);
    const end = millis(booking.end);
    expect(booking).toMatchObject({
      source: "walk-up",
      organizer: { uid: null, name: "Wendy Walk-in", email: null },
      status: "confirmed",
    });
    // Booked in person, so already checked in.
    expect(booking.checkedInAt).toBeInstanceOf(Date);
    expect(end - millis(booking.start)).toBe(30 * MINUTE);
    await expect(statusPanel(page)).toContainText(`Busy until ${clockTime(end, timeZone)}`);
    await expect(statusPanel(page)).toContainText("Wendy Walk-in");

    // A meeting booked at the door can be changed there.
    await page.getByRole("button", { name: "Extend 15 minutes" }).click();
    const extended = end + 15 * MINUTE;
    await expect(statusPanel(page)).toContainText(`Busy until ${clockTime(extended, timeZone)}`);
    expect(millis((await onlyBooking(request, office.officeId)).data.end)).toBe(extended);

    await holdUntil(page, page.getByRole("button", { name: "Hold to end now" }), () =>
      expect(statusPanel(page)).toContainText("Free for the rest of today"),
    );
    expect((await onlyBooking(request, office.officeId)).data.status).toBe("ended");
  });

  test("asks for a sign-in to book a room kept to the office, and books as the member", async ({
    page,
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid, {
      timeZone: midMorningTimeZone(),
      rooms: [{ name: "Focus Room", walkUp: { enabled: true, anonymous: false, maxMinutes: 30 } }],
    });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    await page.goto(await getDoorLink(request, testUser, room));
    await expect(
      page.getByText("Sign in with your Board account to book this room."),
    ).toBeVisible();

    const popupOpened = page.waitForEvent("popup");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const popup = await popupOpened;
    const closed = popup.waitForEvent("close");
    await popup.getByText(testUser.email, { exact: true }).click();
    await closed;

    // Signed in, the page offers booking, as the member, up to the room's longest.
    const bookNow = page.getByRole("region", { name: "Book it now" });
    await expect(bookNow.getByRole("button")).toHaveText(["15 minutes", "30 minutes"]);
    await expect(bookNow.getByLabel("Your name (optional)")).toHaveCount(0);
    await bookNow.getByRole("button", { name: "15 minutes" }).click();

    const { data: booking } = await onlyBooking(request, office.officeId);
    expect(booking).toMatchObject({
      source: "walk-up",
      organizer: { uid: testUser.uid, name: testUser.name, email: testUser.email },
    });
    await expect(statusPanel(page)).toContainText("Busy until");
  });

  test("tells someone signed in from outside the office that only members can book", async ({
    pageAs,
    request,
    testUser,
    intruder,
  }) => {
    const office = await seedOffice(request, testUser.uid);
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    const link = await getDoorLink(request, testUser, room);

    const intruderPage = await pageAs(intruder);
    await intruderPage.goto(link);
    await expect(intruderPage.getByRole("heading", { name: "Focus Room", level: 1 })).toBeVisible();
    await expect(
      intruderPage.getByText(
        "Only people in this office's organization whose role books rooms can book this room here.",
      ),
    ).toBeVisible();
    await expect(intruderPage.getByRole("heading", { name: "Book it now" })).toHaveCount(0);
  });

  test("checks in to a meeting at the door", async ({ page, request, testUser }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, {
      timeZone,
      rooms: [
        {
          name: "Focus Room",
          privacy: "organizer",
          checkIn: { required: true, releaseAfterMinutes: 10, opensMinutesBefore: 5 },
        },
      ],
    });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    const start = Date.now();
    const end = start + 60 * MINUTE;
    await bookRoom(request, testUser, room, { title: "Interview", start, end });
    await page.goto(await getDoorLink(request, testUser, room));

    await expect(statusPanel(page)).toContainText(
      `Check in by ${clockTime(start + 10 * MINUTE, timeZone)}`,
    );
    await page.getByRole("button", { name: `Check in to ${testUser.name}` }).click();

    await expect(statusPanel(page)).toContainText(`Busy until ${clockTime(end, timeZone)}`);
    await expect(page.getByRole("button", { name: /^Check in to/ })).toHaveCount(0);
    expect((await onlyBooking(request, office.officeId)).data.checkedInAt).toBeInstanceOf(Date);
  });

  test("opens nothing from a link without a token, or with one that doesn't match", async ({
    page,
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid);
    const path = `/r/${office.officeId}/${office.rooms[0]!.roomId}`;

    await page.goto(path);
    await expect(page.getByText("Scan the QR code by the room to open its page.")).toBeVisible();

    await page.goto(`${path}?t=p0not-a-real-token`);
    await expect(page.getByRole("alert")).toHaveText(LINK_EXPIRED);
    await expect(page.getByRole("heading", { name: "Focus Room" })).toHaveCount(0);
  });

  test("retires every printed link when the room's QR code is replaced", async ({
    authenticatedPage: page,
    browser,
    baseURL,
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid);
    const { roomId } = office.rooms[0]!;
    await page.goto(`/rooms/${office.officeId}`);

    await page.getByRole("button", { name: "Door display for Focus Room" }).click();
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "Door display" })).toBeVisible();
    await dialog.getByRole("button", { name: "Show QR code" }).click();
    await expect(dialog.getByRole("img", { name: "QR code for Focus Room" })).toBeVisible();
    const openPage = dialog.getByRole("link", { name: "Open the page" });
    const printed = (await openPage.getAttribute("href")) as string;
    expect(printed).toContain(`/r/${office.officeId}/${roomId}?t=`);

    // The printed link works, until the code is replaced.
    const before = await openOnAnotherPhone(browser, baseURL, printed);
    await expect(before.page.getByRole("heading", { name: "Focus Room", level: 1 })).toBeVisible();
    await before.close();

    await holdUntil(page, dialog.getByRole("button", { name: "Hold to replace" }), () =>
      expect(openPage).not.toHaveAttribute("href", printed),
    );
    const replacement = (await openPage.getAttribute("href")) as string;
    expect(
      (await readDocument<Room>(request, `offices/${office.officeId}/rooms/${roomId}`))
        ?.doorTokenVersion,
    ).toBe(1);

    const old = await openOnAnotherPhone(browser, baseURL, printed);
    await expect(old.page.getByRole("alert")).toHaveText(LINK_EXPIRED);
    await old.close();

    const fresh = await openOnAnotherPhone(browser, baseURL, replacement);
    await expect(fresh.page.getByRole("heading", { name: "Focus Room", level: 1 })).toBeVisible();
    await fresh.close();
  });
});
