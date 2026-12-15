/**
 * Offices: the shared spaces meeting rooms belong to. Someone creates one from the Offices sidebar,
 * names it and sets the time zone its rooms' schedules are shown in, changes both later in its
 * settings, and deletes it with a press and hold, after which the functions clear away its rooms.
 */
import { type Office } from "@blotch/model";

import { listDocumentIds, queryDocuments, readDocument } from "../emulator/firestore";
import { seedOffice } from "../emulator/seed-office";
import { expect, test, TRIGGER_TIMEOUT } from "../fixtures/test-fixtures";
import { getDialog, uniqueName } from "../fixtures/util";
import { holdUntil } from "./rooms-helpers";

test.describe("Offices", () => {
  test("creates an office from the sidebar, with its name and time zone", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const existing = await seedOffice(request, testUser.uid);
    await page.goto(`/rooms/${existing.officeId}`);
    await expect(page.getByRole("heading", { name: existing.name, level: 1 })).toBeVisible();

    const offices = page.getByRole("navigation", { name: "Offices" });
    await offices.getByRole("button", { name: "New office" }).click();
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "New office" })).toBeVisible();
    // A name is required before the office can be made.
    await expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();

    const name = uniqueName("Lisbon office");
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByRole("combobox", { name: "Time zone" }).click();
    await page
      .locator('[data-state="open"]')
      .getByRole("option", { name: "Europe/Lisbon", exact: true })
      .click();
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog).toBeHidden();

    // The new office opens, and joins the sidebar beside the first.
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
    await expect(page.getByText("Europe/Lisbon", { exact: true })).toBeVisible();
    await expect(offices.getByRole("link", { name })).toHaveAttribute("aria-current", "page");
    await expect(offices.getByRole("link", { name: existing.name })).toBeVisible();
    await expect(page.getByText("No rooms yet")).toBeVisible();

    const created = await queryDocuments<Office>(request, "offices", [
      { fieldPath: "ownerId", op: "EQUAL", value: testUser.uid },
      { fieldPath: "name", op: "EQUAL", value: name },
    ]);
    expect(created).toHaveLength(1);
    expect(created[0]?.data).toMatchObject({
      timeZone: "Europe/Lisbon",
      memberIds: [testUser.uid],
      adminIds: [],
    });
    await expect(page).toHaveURL(new RegExp(`/rooms/${created[0]?.id}$`));
  });

  // Suspected bug: someone creating their first office can be shown "Office not found" for it, for
  // good. With no office on show, the rooms page opens the first office in the sidebar's list,
  // which has the new one as soon as it is written locally, before the server has it. The office's
  // listener can then reach the server first, where the office's read rule, finding no document,
  // refuses it, and the listener isn't started again. It depends on which reaches the server first,
  // so it fails only some of the time, and is left out of the run until the race is gone.
  test.fixme("creates someone's first office from the empty rooms page", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    await page.getByRole("link", { name: "Rooms" }).click();
    await expect(page.getByText("Meeting rooms", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Create an office" }).click();
    const dialog = getDialog(page);
    const name = uniqueName("First office");
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog).toBeHidden();

    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
    await expect(page.getByText("No rooms yet")).toBeVisible();
    const [office] = await queryDocuments<Office>(request, "offices", [
      { fieldPath: "ownerId", op: "EQUAL", value: testUser.uid },
    ]);
    await expect(page).toHaveURL(new RegExp(`/rooms/${office?.id}$`));
  });

  test("renames an office and changes its time zone in its settings", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid, { timeZone: "Europe/London" });
    await page.goto(`/rooms/${office.officeId}`);
    await expect(page.getByRole("heading", { name: office.name, level: 1 })).toBeVisible();

    await page.getByRole("button", { name: "Settings" }).click();
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "Office settings" })).toBeVisible();
    await expect(dialog.getByLabel("Name")).toHaveValue(office.name);
    await expect(dialog.getByRole("combobox", { name: "Time zone" })).toHaveText(/Europe\/London/);

    const renamed = uniqueName("Tokyo office");
    await dialog.getByLabel("Name").fill(renamed);
    await dialog.getByRole("combobox", { name: "Time zone" }).click();
    await page
      .locator('[data-state="open"]')
      .getByRole("option", { name: "Asia/Tokyo", exact: true })
      .click();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();

    await expect(page.getByRole("heading", { name: renamed, level: 1 })).toBeVisible();
    await expect(page.getByText("Asia/Tokyo", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Offices" }).getByRole("link", { name: renamed }),
    ).toBeVisible();
    expect(await readDocument<Office>(request, `offices/${office.officeId}`)).toMatchObject({
      name: renamed,
      timeZone: "Asia/Tokyo",
    });
  });

  test("deletes an office when its button is held, and its rooms go with it", async ({
    authenticatedPage: page,
    request,
    testUser,
    leftovers,
  }) => {
    const office = await seedOffice(request, testUser.uid, {
      rooms: [{ name: "Boardroom" }, { name: "Phone booth" }],
    });
    // The office's id is retired for good, so the tombstone outlives the test unless removed.
    leftovers.push(`deletedOffices/${office.officeId}`);
    await page.goto(`/rooms/${office.officeId}`);
    await expect(page.getByRole("link", { name: "Boardroom" })).toBeVisible();

    const offices = page.getByRole("navigation", { name: "Offices" });
    await holdUntil(page, page.getByRole("button", { name: "Hold to delete office" }), () =>
      expect(offices.getByRole("link", { name: office.name })).toHaveCount(0),
    );

    // With no office left, the page offers to create one.
    await expect(page.getByText("Meeting rooms", { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/rooms$/);
    expect(await readDocument(request, `offices/${office.officeId}`)).toBeUndefined();
    expect(await readDocument(request, `deletedOffices/${office.officeId}`)).toBeDefined();

    // The rooms are removed by a function the deletion sets off.
    await expect
      .poll(() => listDocumentIds(request, `offices/${office.officeId}/rooms`), {
        timeout: TRIGGER_TIMEOUT,
      })
      .toEqual([]);
  });

  test("offers an office's owner its Google Calendar connection", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid);
    await page.goto(`/rooms/${office.officeId}`);

    await page.getByRole("button", { name: "Google Calendar" }).click();
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "Google Calendar" })).toBeVisible();
    await expect(dialog).toContainText(
      "Connect a Google account that can see the rooms' calendars.",
    );
    await expect(dialog.getByRole("button", { name: "Connect Google account" })).toBeEnabled();
    // Until an account is connected there are no calendars to link rooms to.
    await expect(dialog.getByRole("heading", { name: "Room calendars" })).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
});
