/**
 * What each role in an organization may do with its offices. Everyone in the organization sees its
 * offices and, in a role that books rooms, books them; room managers also set up rooms and the
 * office's facilities, and admins also run the office itself. Someone outside the organization sees
 * nothing of them, and nor does someone who has left it.
 *
 * Two people are signed in at once, in browsers of their own, so each change of role is seen
 * arriving at the other person's page as it is made.
 */
import { type Page } from "@playwright/test";

import { readDocument, seedDocuments } from "../emulator/firestore";
import { seedOffice } from "../emulator/seed-office";
import { addToOrganization } from "../emulator/seed-organization";
import { expect, test } from "../fixtures/test-fixtures";
import { getDialog } from "../fixtures/util";

/** The button that opens the account menu, named for the organization being worked in. */
const accountButton = (page: Page) => page.getByRole("button", { name: /^Account menu/ });

/** Gives someone in the organization on the settings page another role, from its Members tab. */
async function chooseRole(page: Page, name: string, role: string) {
  await page.getByRole("combobox", { name: `Role for ${name}` }).click();
  await page.getByRole("option", { name: role, exact: true }).click();
}

/** "Office not found", or the alert a refused read shows instead. */
const notFound = (page: Page) =>
  page
    .getByText("Office not found")
    .or(page.getByRole("alert").filter({ hasText: "Couldn't load" }));

test.describe("Office roles", () => {
  test("opens an organization's offices to everyone in it, and to no one outside it", async ({
    authenticatedPage: page,
    pageAs,
    request,
    testUser,
    teammate,
    intruder,
  }) => {
    await addToOrganization(request, testUser.uid, teammate.uid);
    const office = await seedOffice(request, testUser.uid, { rooms: [{ name: "Private suite" }] });

    // The link takes the teammate, working in an organization of their own, into this one.
    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/rooms/${office.officeId}`);
    await expect(teammatePage.getByRole("heading", { name: office.name, level: 1 })).toBeVisible();
    await expect(teammatePage.getByRole("link", { name: "Private suite" })).toBeVisible();
    await expect(accountButton(teammatePage)).toHaveAccessibleName(
      "Account menu, in Test's organization",
    );
    await expect(
      teammatePage.getByRole("navigation", { name: "Offices" }).getByRole("link", {
        name: office.name,
      }),
    ).toBeVisible();

    const intruderPage = await pageAs(intruder);
    await intruderPage.goto(`/rooms/${office.officeId}`);
    await expect(notFound(intruderPage)).toBeVisible();
    await expect(intruderPage.getByText(office.name)).toHaveCount(0);
    await expect(intruderPage.getByText("Private suite")).toHaveCount(0);

    // Taken out of the organization, the teammate loses its offices with it.
    await page.goto("/organization");
    await page.getByRole("tab", { name: "Members" }).click();
    await page
      .getByRole("button", { name: `Remove ${teammate.name} from the organization` })
      .click();
    await expect
      .poll(() => readDocument(request, `organizations/${testUser.uid}/members/${teammate.uid}`))
      .toBeUndefined();
    await teammatePage.goto(`/rooms/${office.officeId}`);
    await expect(notFound(teammatePage)).toBeVisible();
    await expect(teammatePage.getByText("Private suite")).toHaveCount(0);
  });

  test("gives each role the controls it may use, as the owner changes it", async ({
    authenticatedPage: page,
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    await addToOrganization(request, testUser.uid, teammate.uid);
    const office = await seedOffice(request, testUser.uid);
    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/rooms/${office.officeId}`);
    await expect(teammatePage.getByRole("heading", { name: office.name, level: 1 })).toBeVisible();

    const addRoom = teammatePage.getByRole("button", { name: "Add room" });
    const facilities = teammatePage.getByRole("button", { name: "Facilities" });
    const settings = teammatePage.getByRole("button", { name: "Settings" });
    const google = teammatePage.getByRole("button", { name: "Google Calendar" });
    const deleteOffice = teammatePage.getByRole("button", { name: "Hold to delete office" });
    const doorDisplay = teammatePage.getByRole("button", { name: "Door display for Focus Room" });
    const editRoom = teammatePage.getByRole("button", { name: "Edit Focus Room" });

    // A member sees the rooms and books them, but sets nothing up.
    await expect(teammatePage.getByRole("button", { name: "Book Focus Room" })).toBeVisible();
    for (const control of [addRoom, facilities, settings, google, deleteOffice, doorDisplay]) {
      await expect(control).toHaveCount(0);
    }
    await expect(editRoom).toHaveCount(0);
    // Who's in the office is who's in the organization, so there's no list of its own to keep.
    await expect(teammatePage.getByRole("button", { name: /^Members/ })).toHaveCount(0);
    await expect(teammatePage.getByRole("button", { name: /leave/i })).toHaveCount(0);

    // The owner makes them a room manager.
    await page.goto("/organization");
    await page.getByRole("tab", { name: "Members" }).click();
    await chooseRole(page, teammate.name, "Room manager");
    await expect
      .poll(() => readDocument(request, `organizations/${testUser.uid}/members/${teammate.uid}`))
      .toMatchObject({ role: "roomManager" });

    // A room manager sets up rooms and facilities, but doesn't run the office.
    for (const control of [addRoom, facilities, doorDisplay, editRoom]) {
      await expect(control).toBeVisible();
    }
    // Connecting the office's Google account is running it.
    for (const control of [settings, google, deleteOffice]) {
      await expect(control).toHaveCount(0);
    }

    // The owner makes them an admin, who runs the office too.
    await chooseRole(page, teammate.name, "Admin");
    for (const control of [settings, google, deleteOffice, addRoom]) {
      await expect(control).toBeVisible();
    }
  });

  test("keeps a role from booking, or from asking people from outside, without the permission", async ({
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const now = new Date();
    const role = (name: string, permissions: string[]) => ({
      name,
      permissions,
      createdAt: now,
      updatedAt: now,
    });
    await seedDocuments(request, {
      [`organizations/${testUser.uid}/roles/r-insiders`]: role("Insiders", ["rooms.book"]),
      [`organizations/${testUser.uid}/roles/r-viewers`]: role("Viewers", []),
    });
    await addToOrganization(request, testUser.uid, teammate.uid, { role: "r-insiders" });
    const office = await seedOffice(request, testUser.uid);
    const { roomId } = office.rooms[0]!;

    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/rooms/${office.officeId}/${roomId}`);
    await teammatePage.getByRole("button", { name: "Book", exact: true }).click();
    const dialog = getDialog(teammatePage);
    await dialog.getByLabel("Attendees").fill("someone@elsewhere.example");
    await expect(
      teammatePage.getByText("Your role can only add people in the organization."),
    ).toBeVisible();
    await expect(teammatePage.getByRole("option", { name: /someone@elsewhere/ })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();

    // A role that may not book rooms sees them, but is offered no way to book.
    await addToOrganization(request, testUser.uid, teammate.uid, { role: "r-viewers" });
    await expect(teammatePage.getByRole("button", { name: "Book", exact: true })).toHaveCount(0);
    await teammatePage.goto(`/rooms/${office.officeId}`);
    await expect(teammatePage.getByRole("link", { name: "Focus Room" })).toBeVisible();
    await expect(teammatePage.getByRole("button", { name: "Book Focus Room" })).toHaveCount(0);
  });
});
