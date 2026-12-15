/**
 * An office's members and what each role may do. The owner invites people by the address they sign
 * in to Board with, gives them a role and can take them off the office again. A member can leave on
 * their own. Each role sees only the controls it may use: members see the rooms and book them, room
 * managers also set up rooms and the office's facilities, and admins also run the office itself.
 *
 * Two people are signed in at once, in browsers of their own, so each change is seen arriving at the
 * other person's page as it is made.
 */
import { type Office } from "@blotch/model";
import { type Page } from "@playwright/test";

import { readDocument } from "../emulator/firestore";
import { seedOffice } from "../emulator/seed-office";
import { expect, test } from "../fixtures/test-fixtures";
import { getDialog } from "../fixtures/util";
import { holdUntil } from "./rooms-helpers";

/**
 * Opens the office's Members dialog.
 */
async function openMembers(page: Page) {
  await page.getByRole("button", { name: /^Members \(\d+\)$/ }).click();
  const dialog = getDialog(page);
  await expect(dialog.getByRole("heading", { name: "Members" })).toBeVisible();
  return dialog;
}

test.describe("Office members", () => {
  test("invites a teammate by email, who then sees the office", async ({
    authenticatedPage: page,
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const office = await seedOffice(request, testUser.uid);
    await page.goto(`/rooms/${office.officeId}`);

    const dialog = await openMembers(page);
    await dialog.getByRole("textbox", { name: "Invite by email" }).fill(teammate.email);
    await dialog.getByRole("button", { name: "Invite" }).click();

    await expect(dialog.getByText(`Added ${teammate.email} to the office`)).toBeVisible();
    await expect(dialog.getByText(teammate.name, { exact: true })).toBeVisible();
    await expect(dialog.getByRole("combobox", { name: `Role for ${teammate.name}` })).toHaveText(
      /Member/,
    );
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("button", { name: "Members (2)" })).toBeVisible();

    const stored = await readDocument<Office>(request, `offices/${office.officeId}`);
    expect(stored?.memberIds).toEqual([testUser.uid, teammate.uid]);

    // The rooms page opens the first office its visitor belongs to.
    const teammatePage = await pageAs(teammate);
    await teammatePage.getByRole("link", { name: "Rooms" }).click();
    await expect(teammatePage.getByRole("heading", { name: office.name, level: 1 })).toBeVisible();
    await expect(teammatePage.getByRole("link", { name: "Focus Room" })).toBeVisible();
  });

  test("tells the inviter when nobody has signed in with an address, or they're already in", async ({
    authenticatedPage: page,
    request,
    testUser,
    teammate,
  }) => {
    const office = await seedOffice(request, testUser.uid, { members: [teammate.uid] });
    await page.goto(`/rooms/${office.officeId}`);

    const dialog = await openMembers(page);
    const invite = dialog.getByRole("textbox", { name: "Invite by email" });
    await invite.fill("nobody-at-all@example.com");
    await dialog.getByRole("button", { name: "Invite" }).click();
    await expect(dialog.getByRole("alert")).toContainText(
      "No Board user found with email: nobody-at-all@example.com",
    );

    await invite.fill(teammate.email);
    await dialog.getByRole("button", { name: "Invite" }).click();
    await expect(dialog.getByText(`${teammate.email} is already in this office`)).toBeVisible();

    const stored = await readDocument<Office>(request, `offices/${office.officeId}`);
    expect(stored?.memberIds).toEqual([testUser.uid, teammate.uid]);
  });

  test("gives each role the controls it may use, as the owner changes it", async ({
    authenticatedPage: page,
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const office = await seedOffice(request, testUser.uid, { members: [teammate.uid] });
    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/rooms/${office.officeId}`);
    const heading = teammatePage.getByRole("heading", { name: office.name, level: 1 });
    await expect(heading).toBeVisible();

    const addRoom = teammatePage.getByRole("button", { name: "Add room" });
    const facilities = teammatePage.getByRole("button", { name: "Facilities" });
    const settings = teammatePage.getByRole("button", { name: "Settings" });
    const doorDisplay = teammatePage.getByRole("button", { name: "Door display for Focus Room" });
    const editRoom = teammatePage.getByRole("button", { name: "Edit Focus Room" });

    // A member sees the rooms and books them, and can leave, but sets nothing up.
    await expect(teammatePage.getByRole("button", { name: "Book Focus Room" })).toBeVisible();
    await expect(teammatePage.getByRole("button", { name: "Hold to leave" })).toBeVisible();
    for (const control of [addRoom, facilities, settings, doorDisplay, editRoom]) {
      await expect(control).toHaveCount(0);
    }
    await expect(teammatePage.getByRole("button", { name: "Google Calendar" })).toHaveCount(0);
    await expect(teammatePage.getByRole("button", { name: "Hold to delete office" })).toHaveCount(
      0,
    );
    const teammateMembers = await openMembers(teammatePage);
    await expect(teammateMembers.getByRole("textbox", { name: "Invite by email" })).toHaveCount(0);
    await expect(teammateMembers.getByRole("combobox")).toHaveCount(0);
    await teammateMembers.getByRole("button", { name: "Done" }).click();

    // The owner makes them a room manager.
    await page.goto(`/rooms/${office.officeId}`);
    const members = await openMembers(page);
    const role = members.getByRole("combobox", { name: `Role for ${teammate.name}` });
    await role.click();
    await page
      .locator('[data-state="open"]')
      .getByRole("option", { name: "Room manager", exact: true })
      .click();
    await expect(role).toHaveText(/Room manager/);
    await expect
      .poll(
        async () =>
          (await readDocument<Office>(request, `offices/${office.officeId}`))?.roomManagerIds,
      )
      .toEqual([teammate.uid]);

    // A room manager sets up rooms and facilities, but not the office or its members.
    for (const control of [addRoom, facilities, doorDisplay, editRoom]) {
      await expect(control).toBeVisible();
    }
    await expect(settings).toHaveCount(0);
    // Connecting the office's Google account is the admins' call.
    await expect(teammatePage.getByRole("button", { name: "Google Calendar" })).toHaveCount(0);
    const managerMembers = await openMembers(teammatePage);
    await expect(managerMembers.getByRole("textbox", { name: "Invite by email" })).toHaveCount(0);
    await managerMembers.getByRole("button", { name: "Done" }).click();

    // The owner makes them an admin.
    await role.click();
    await page
      .locator('[data-state="open"]')
      .getByRole("option", { name: "Admin", exact: true })
      .click();
    await expect(role).toHaveText(/Admin/);
    await expect
      .poll(async () => {
        const stored = await readDocument<Office>(request, `offices/${office.officeId}`);
        return { adminIds: stored?.adminIds, roomManagerIds: stored?.roomManagerIds };
      })
      .toEqual({ adminIds: [teammate.uid], roomManagerIds: [] });

    // An admin runs the office too: its settings, its Google account and its members.
    await expect(settings).toBeVisible();
    await expect(teammatePage.getByRole("button", { name: "Google Calendar" })).toBeVisible();
    const adminMembers = await openMembers(teammatePage);
    await expect(adminMembers.getByRole("textbox", { name: "Invite by email" })).toBeVisible();
    // Only the owner chooses admins, and nobody changes the owner's role.
    await expect(
      adminMembers.getByRole("combobox", { name: `Role for ${testUser.name}` }),
    ).toHaveCount(0);
    await expect(adminMembers.getByText("Owner", { exact: true })).toBeVisible();
    // Only the owner deletes the office.
    await expect(teammatePage.getByRole("button", { name: "Hold to delete office" })).toHaveCount(
      0,
    );
  });

  test("removes a member, who loses the office at once", async ({
    authenticatedPage: page,
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const office = await seedOffice(request, testUser.uid, { members: [teammate.uid] });
    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/rooms/${office.officeId}`);
    await expect(teammatePage.getByRole("heading", { name: office.name, level: 1 })).toBeVisible();

    await page.goto(`/rooms/${office.officeId}`);
    const members = await openMembers(page);
    await members.getByRole("button", { name: `Remove ${teammate.name} from the office` }).click();
    await expect(members.getByText(teammate.name, { exact: true })).toHaveCount(0);
    await members.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("button", { name: "Members (1)" })).toBeVisible();

    await expect(teammatePage.getByText("Office not found")).toBeVisible();
    const stored = await readDocument<Office>(request, `offices/${office.officeId}`);
    expect(stored?.memberIds).toEqual([testUser.uid]);
  });

  test("lets a member leave the office by holding the button", async ({
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const office = await seedOffice(request, testUser.uid, { members: [teammate.uid] });
    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/rooms/${office.officeId}`);
    await expect(teammatePage.getByRole("heading", { name: office.name, level: 1 })).toBeVisible();

    await holdUntil(teammatePage, teammatePage.getByRole("button", { name: "Hold to leave" }), () =>
      expect(teammatePage).toHaveURL(/\/rooms$/),
    );

    await expect(teammatePage.getByText("Meeting rooms", { exact: true })).toBeVisible();
    await expect(
      teammatePage.getByRole("navigation", { name: "Offices" }).getByRole("link"),
    ).toHaveCount(0);
    const stored = await readDocument<Office>(request, `offices/${office.officeId}`);
    expect(stored?.memberIds).toEqual([testUser.uid]);
  });

  test("shows someone outside the office nothing of it", async ({
    pageAs,
    request,
    testUser,
    teammate,
    intruder,
  }) => {
    const office = await seedOffice(request, testUser.uid, {
      members: [teammate.uid],
      rooms: [{ name: "Private suite" }],
    });

    // A member opens it, as a check that the office is there to see.
    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/rooms/${office.officeId}`);
    await expect(teammatePage.getByRole("link", { name: "Private suite" })).toBeVisible();

    const intruderPage = await pageAs(intruder);
    await intruderPage.goto(`/rooms/${office.officeId}`);
    await expect(intruderPage.getByText("Office not found")).toBeVisible();
    await expect(intruderPage.getByText(office.name)).toHaveCount(0);
    await expect(intruderPage.getByText("Private suite")).toHaveCount(0);
  });
});
