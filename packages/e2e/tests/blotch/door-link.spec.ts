/**
 * The QR code on a Blotch door display, which leads whoever scans it to the room's walk-up page.
 *
 * The display API hands the widget the link to draw, with a door token of the day. Following it
 * lets someone at the door book the room on the spot, and the booking makes its way back to the
 * frame as a push, so the door shows the room taken while the person is still standing there.
 * Replacing the room's door links retires every link already out, the one on the display included,
 * and the display is told to fetch its new one.
 */
import {
  newBlotchFrame,
  readDisplay,
  statusAt,
  waitForNextPushWindow,
  waitForPush,
} from "../emulator/blotch-frame";
import { createDisplayKey, resetRateLimits, roomOf, seedOffice } from "../emulator/seed-office";
import { expect, PUSH_TIMEOUT, test } from "../fixtures/test-fixtures";
import { getDialog, holdToConfirm } from "../fixtures/util";

test.describe("Door display QR code", () => {
  // Each test drives the walk-up page and then waits on a push, which can wait behind earlier
  // tests' triggers.
  test.beforeEach(() => test.setTimeout(2 * PUSH_TIMEOUT));
  // Every test's browser calls the walk-up page from the same address, which it limits.
  test.beforeEach(({ request }) => resetRateLimits(request));

  test("someone scans the display's code, books the room, and the display shows it taken", async ({
    page,
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid, {
      rooms: [{ name: "Thames", walkUp: { enabled: true, anonymous: true, maxMinutes: 60 } }],
    });
    const { key } = await createDisplayKey(request, testUser, roomOf(office));
    const frame = newBlotchFrame();
    const { actionUrl } = await readDisplay(request, key, frame);

    // Whoever scans it needs no Board account in a room that takes anyone's bookings.
    await page.goto(actionUrl);
    await expect(page.getByRole("heading", { name: "Thames" })).toBeVisible();
    await expect(page.getByText("Free for the rest of today")).toBeVisible();
    await page.getByLabel("Your name (optional)").fill("Pat at the door");
    await waitForNextPushWindow();
    const since = Date.now();
    await page.getByRole("button", { name: "30 minutes" }).click();
    await expect(page.getByText(/^Busy until /)).toBeVisible();

    await waitForPush(request, frame, { since, timeout: PUSH_TIMEOUT });
    const display = await readDisplay(request, key, frame);
    expect(display.bookings).toEqual([expect.objectContaining({ organizer: "Pat at the door" })]);
    expect(statusAt(display)).toBe("busy");
  });

  test("replacing the room's door links retires the display's, and gives it the new one", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid, { rooms: [{ name: "Thames" }] });
    const room = roomOf(office);
    const { key } = await createDisplayKey(request, testUser, room);
    const frame = newBlotchFrame();
    const before = await readDisplay(request, key, frame);

    await page.goto(`/rooms/${room.officeId}`);
    await page.getByRole("button", { name: "Door display for Thames" }).click();
    const dialog = getDialog(page);
    await dialog.getByRole("button", { name: "Show QR code" }).click();
    await expect(dialog.getByRole("img", { name: "QR code for Thames" })).toBeVisible();
    const printed = dialog.getByRole("link", { name: "Open the page" });
    const printedBefore = await printed.getAttribute("href");

    await waitForNextPushWindow();
    const since = Date.now();
    await holdToConfirm(page, dialog.getByRole("button", { name: "Hold to replace" }), () =>
      expect(printed).not.toHaveAttribute("href", printedBefore ?? ""),
    );

    await waitForPush(request, frame, { since, timeout: PUSH_TIMEOUT });
    const after = await readDisplay(request, key, frame);
    expect(after.actionUrl).not.toBe(before.actionUrl);

    // A new tab, as a phone that scans a code is, without a door token saved from before.
    const door = await page.context().newPage();
    for (const retired of [before.actionUrl, printedBefore ?? ""]) {
      await door.goto(retired);
      await expect(door.getByRole("alert")).toHaveText(
        "This link has expired. Scan the code at the room again.",
      );
    }
    await door.goto(after.actionUrl);
    await expect(door.getByRole("heading", { name: "Thames" })).toBeVisible();
  });
});
