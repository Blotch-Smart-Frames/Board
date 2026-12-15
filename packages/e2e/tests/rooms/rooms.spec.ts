/**
 * Setting up an office's meeting rooms: adding one with its seats, location, facilities and how its
 * door behaves (what door displays show, check-in, booking at the door), changing those later, and
 * deleting it. Also the office's own facilities, which rooms can then list and people filter by,
 * and the filter for rooms free right now.
 */
import { type Office, type Room } from "@blotch/model";
import { type Locator, type Page } from "@playwright/test";

import { listDocumentIds, readDocument } from "../emulator/firestore";
import { bookRoom, seedOffice } from "../emulator/seed-office";
import { expect, test } from "../fixtures/test-fixtures";
import { getDialog } from "../fixtures/util";
import { clockTime, holdUntil, midMorningTimeZone, MINUTE } from "./rooms-helpers";

/**
 * The cards of the rooms on show: the list's own items, not the facilities listed inside each.
 */
function roomCards(page: Page): Locator {
  return page.getByRole("list", { name: "Rooms" }).locator(":scope > li");
}

function roomCard(page: Page, name: string): Locator {
  return roomCards(page).filter({ has: page.getByRole("link", { name, exact: true }) });
}

test.describe("Rooms", () => {
  test("adds a room with its details and how its door behaves", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid, { rooms: [] });
    await page.goto(`/rooms/${office.officeId}`);
    await expect(page.getByText("No rooms yet")).toBeVisible();

    await page.getByRole("button", { name: "Add room" }).click();
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "New room" })).toBeVisible();
    await dialog.getByLabel("Name").fill("Boardroom");
    await dialog.getByLabel("Seats").fill("12");
    await dialog.getByLabel("Location").fill("2nd floor");
    await dialog.getByRole("checkbox", { name: "Whiteboard" }).click();
    await dialog.getByRole("checkbox", { name: "Video calls" }).click();
    await dialog.getByRole("radio", { name: "Meeting title and who booked it" }).check();

    await dialog.getByRole("checkbox", { name: "Give the room back if nobody checks in" }).click();
    await dialog.getByLabel("Release after (minutes)").fill("15");
    await dialog.getByLabel("Opens before (minutes)").fill("10");

    // Booking at the door is on for a new room; this one lets anyone at the door book it.
    await expect(
      dialog.getByRole("checkbox", { name: "Let people book from the room's QR code" }),
    ).toBeChecked();
    await dialog.getByRole("checkbox", { name: "Without signing in to Board" }).click();
    await dialog.getByRole("combobox", { name: "Longest booking" }).click();
    await page
      .locator('[data-state="open"]')
      .getByRole("option", { name: "30 minutes", exact: true })
      .click();

    await dialog.getByRole("button", { name: "Add room" }).click();
    await expect(dialog).toBeHidden();

    const card = roomCard(page, "Boardroom");
    await expect(card).toContainText("Seats 12 · 2nd floor");
    await expect(card.getByRole("list", { name: "Facilities" })).toContainText("Whiteboard");
    await expect(card.getByRole("list", { name: "Facilities" })).toContainText("Video calls");

    const [roomId] = await listDocumentIds(request, `offices/${office.officeId}/rooms`);
    const room = await readDocument<Room>(request, `offices/${office.officeId}/rooms/${roomId}`);
    expect(room).toMatchObject({
      name: "Boardroom",
      capacity: 12,
      floor: "2nd floor",
      privacy: "full",
      checkIn: { required: true, releaseAfterMinutes: 15, opensMinutesBefore: 10 },
      walkUp: { enabled: true, anonymous: true, maxMinutes: 30 },
    });
    expect([...(room?.amenities ?? [])].sort()).toEqual(["video-call", "whiteboard"]);
  });

  test("changes a room's settings", async ({ authenticatedPage: page, request, testUser }) => {
    const office = await seedOffice(request, testUser.uid, {
      rooms: [{ name: "Huddle", capacity: 4, amenities: ["display"] }],
    });
    const { roomId } = office.rooms[0]!;
    await page.goto(`/rooms/${office.officeId}`);

    await page.getByRole("button", { name: "Edit Huddle" }).click();
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "Edit room" })).toBeVisible();
    await expect(dialog.getByLabel("Name")).toHaveValue("Huddle");
    await expect(dialog.getByRole("checkbox", { name: "Display" })).toBeChecked();

    await dialog.getByLabel("Name").fill("Huddle space");
    // The stepper beside the seats counts them up one at a time.
    await dialog.getByRole("button", { name: "Increase" }).first().click();
    await dialog.getByRole("checkbox", { name: "Display" }).click();
    await dialog.getByRole("radio", { name: "Only that the room is busy" }).check();
    await dialog.getByRole("checkbox", { name: "Let people book from the room's QR code" }).click();
    await expect(dialog.getByRole("checkbox", { name: "Without signing in to Board" })).toHaveCount(
      0,
    );
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();

    const card = roomCard(page, "Huddle space");
    await expect(card).toContainText("Seats 5");
    await expect(card.getByRole("list", { name: "Facilities" })).toHaveCount(0);
    expect(
      await readDocument<Room>(request, `offices/${office.officeId}/rooms/${roomId}`),
    ).toMatchObject({
      name: "Huddle space",
      capacity: 5,
      amenities: [],
      privacy: "busy",
      walkUp: { enabled: false },
    });
  });

  test("deletes a room when its delete button is held", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid, {
      rooms: [{ name: "Old storeroom" }, { name: "Library" }],
    });
    await page.goto(`/rooms/${office.officeId}`);
    await expect(roomCards(page)).toHaveCount(2);

    await holdUntil(page, page.getByRole("button", { name: "Hold to delete Old storeroom" }), () =>
      expect(roomCards(page)).toHaveCount(1),
    );

    await expect(roomCard(page, "Library")).toBeVisible();
    // The card goes as soon as the app makes the change, a moment before the server has it.
    await expect
      .poll(() => listDocumentIds(request, `offices/${office.officeId}/rooms`))
      .toEqual([office.rooms[1]!.roomId]);
  });

  test("adds the office's own facility, which rooms list and people filter by", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid, {
      rooms: [{ name: "Studio" }, { name: "Kitchen table" }],
    });
    const studio = office.rooms[0]!.roomId;
    await page.goto(`/rooms/${office.officeId}`);

    await page.getByRole("button", { name: "Facilities" }).click();
    const facilities = getDialog(page);
    await expect(facilities.getByRole("heading", { name: "Facilities" })).toBeVisible();
    await expect(facilities.getByText("None yet.")).toBeVisible();
    await facilities.getByRole("textbox", { name: "New facility" }).fill("Zoom Room");
    await facilities.getByRole("button", { name: "Add" }).click();
    await expect(facilities.getByRole("textbox", { name: "Name for Zoom Room" })).toHaveValue(
      "Zoom Room",
    );
    await facilities.getByRole("button", { name: "Save" }).click();
    await expect(facilities).toBeHidden();

    await expect
      .poll(async () =>
        Object.values(
          (await readDocument<Office>(request, `offices/${office.officeId}`))?.facilities ?? {},
        ),
      )
      .toEqual(["Zoom Room"]);

    // The studio gets it.
    await page.getByRole("button", { name: "Edit Studio" }).click();
    const edit = getDialog(page);
    await expect(edit.getByText("This office's own")).toBeVisible();
    await edit.getByRole("checkbox", { name: "Zoom Room" }).click();
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(edit).toBeHidden();
    await expect(roomCard(page, "Studio").getByRole("list", { name: "Facilities" })).toContainText(
      "Zoom Room",
    );

    // Filtering by it leaves only the room that has it.
    const filters = page.getByRole("group", { name: "Filter rooms" });
    await filters.getByRole("button", { name: "Zoom Room" }).click();
    await expect(roomCards(page)).toHaveCount(1);
    await expect(roomCard(page, "Studio")).toBeVisible();
    await filters.getByRole("button", { name: "Zoom Room" }).click();
    await expect(roomCards(page)).toHaveCount(2);

    // Removing it from the office takes it off the room too.
    await page.getByRole("button", { name: "Facilities" }).click();
    await facilities.getByRole("button", { name: "Remove Zoom Room" }).click();
    await expect(
      facilities.getByText("Removing a facility takes it off every room that has it."),
    ).toBeVisible();
    await facilities.getByRole("button", { name: "Save" }).click();
    await expect(facilities).toBeHidden();

    await expect(roomCard(page, "Studio").getByRole("list", { name: "Facilities" })).toHaveCount(0);
    await expect(filters.getByRole("button", { name: "Zoom Room" })).toHaveCount(0);
    await expect
      .poll(async () => {
        const room = await readDocument<Room>(
          request,
          `offices/${office.officeId}/rooms/${studio}`,
        );
        return room?.customFacilities;
      })
      .toEqual([]);
  });

  test("filters the rooms down to the ones free right now", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, {
      timeZone,
      rooms: [{ name: "Busy room" }, { name: "Quiet room" }],
    });
    const end = Date.now() + 30 * MINUTE;
    await bookRoom(
      request,
      testUser,
      { officeId: office.officeId, roomId: office.rooms[0]!.roomId },
      { title: "Stand-up", start: Date.now(), end },
    );
    await page.goto(`/rooms/${office.officeId}`);

    await expect(roomCard(page, "Busy room")).toContainText(
      `Busy until ${clockTime(end, timeZone)}`,
    );
    await expect(roomCard(page, "Quiet room")).toContainText("Free for the rest of today");

    const freeNow = page.getByRole("group", { name: "Filter rooms" }).getByRole("button", {
      name: "Free now",
    });
    await freeNow.click();
    await expect(freeNow).toHaveAttribute("aria-pressed", "true");
    await expect(roomCards(page)).toHaveCount(1);
    await expect(roomCard(page, "Quiet room")).toBeVisible();

    await freeNow.click();
    await expect(roomCards(page)).toHaveCount(2);
  });
});
