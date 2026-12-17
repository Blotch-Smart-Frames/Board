/**
 * The organization settings page: people added and invited, roles changed and made, and the
 * organization handed over, left and deleted.
 */
import { type Page } from "@playwright/test";

import { readDocument } from "../emulator/firestore";
import { seedOrganization } from "../emulator/seed-organization";
import { expect, test } from "../fixtures/test-fixtures";
import { getDialog, holdToConfirm, signInFromSignInPage } from "../fixtures/util";

/** Opens the page with `orgId` as the organization being worked in, as a past switch leaves it. */
async function openSettingsIn(page: Page, uid: string, orgId: string) {
  await page.addInitScript(
    ([key, id]) => window.localStorage.setItem(key!, id!),
    [`board.organization.${uid}`, orgId],
  );
}

async function goToSettings(page: Page) {
  await page.getByRole("button", { name: /^Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Organization settings" }).click();
  await expect(page).toHaveURL(/\/organization$/);
}

/** A member's row in the members list. */
const memberRow = (page: Page, name: string) =>
  page.getByRole("list", { name: "Members" }).getByRole("listitem").filter({ hasText: name });

async function chooseOption(page: Page, combobox: string, option: string) {
  await page.getByRole("combobox", { name: combobox }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test.describe("Organization settings", () => {
  test("adds and invites people, changes a role and removes someone", async ({
    page,
    request,
    testUser,
    teammate,
    leftovers,
  }) => {
    const orgId = await seedOrganization(request, testUser.uid, { name: "Acme Robotics" });
    leftovers.push(`organizations/${orgId}`);
    await openSettingsIn(page, testUser.uid, orgId);
    await signInFromSignInPage(page, testUser);
    await goToSettings(page);
    await expect(page.getByRole("heading", { level: 1, name: "Acme Robotics" })).toBeVisible();
    await expect(page.getByText("Your role: Owner")).toBeVisible();
    await page.getByRole("tab", { name: "Members" }).click();

    // Someone who has used Board joins at once, in the role chosen.
    await page.getByLabel("Email address to add").fill(teammate.email);
    await chooseOption(page, "Role for the person added", "Room manager");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(memberRow(page, "Tess Teammate")).toBeVisible();
    await expect
      .poll(() => readDocument(request, `organizations/${orgId}/members/${teammate.uid}`))
      .toMatchObject({ role: "roomManager", addedBy: testUser.uid });

    // Anyone else is invited, and the invitation can be taken back.
    const newcomer = `newcomer-${orgId}@example.com`;
    await page.getByLabel("Email address to add").fill(newcomer);
    await chooseOption(page, "Role for the person added", "Member");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    const invited = page.getByRole("list", { name: "Invited" });
    await expect(invited.getByText(newcomer)).toBeVisible();
    await expect
      .poll(() => readDocument(request, `organizations/${orgId}/invites/${newcomer}`))
      .toMatchObject({ role: "member", invitedBy: testUser.uid });
    await page.getByRole("button", { name: `Cancel the invitation to ${newcomer}` }).click();
    await expect(invited).toHaveCount(0);
    await expect
      .poll(() => readDocument(request, `organizations/${orgId}/invites/${newcomer}`))
      .toBeUndefined();

    await chooseOption(page, "Role for Tess Teammate", "Admin");
    await expect
      .poll(() => readDocument(request, `organizations/${orgId}/members/${teammate.uid}`))
      .toMatchObject({ role: "admin" });

    await page.getByRole("button", { name: "Remove Tess Teammate from the organization" }).click();
    await expect(memberRow(page, "Tess Teammate")).toHaveCount(0);
    await expect
      .poll(() => readDocument(request, `organizations/${orgId}/members/${teammate.uid}`))
      .toBeUndefined();
  });

  test("makes a custom role, which its holder sees as theirs, with no say over anyone", async ({
    page,
    pageAs,
    request,
    testUser,
    teammate,
    leftovers,
  }) => {
    const orgId = await seedOrganization(request, testUser.uid, {
      name: "Acme Robotics",
      members: { [teammate.uid]: "member" },
    });
    leftovers.push(`organizations/${orgId}`);
    await openSettingsIn(page, testUser.uid, orgId);
    await signInFromSignInPage(page, testUser);
    await goToSettings(page);

    await page.getByRole("tab", { name: "Roles" }).click();
    await page.getByRole("button", { name: "New role" }).click();
    const dialog = getDialog(page);
    await dialog.getByRole("textbox", { name: "Name" }).fill("Visitors");
    await dialog.getByRole("checkbox", { name: "Book rooms" }).click();
    await dialog.getByRole("button", { name: "Create role" }).click();
    await expect(dialog).toBeHidden();
    const visitors = page.getByRole("list", { name: "Custom roles" }).getByRole("listitem");
    await expect(visitors).toHaveText(/Visitors\s*1 permission · held by 0 people/);
    await expect(
      page.getByRole("table").getByRole("columnheader", { name: "Visitors" }),
    ).toBeVisible();

    await page.getByRole("tab", { name: "Members" }).click();
    await chooseOption(page, "Role for Tess Teammate", "Visitors");
    await expect(memberRow(page, "Tess Teammate")).toContainText("Visitors");

    const tess = await pageAs(teammate);
    await tess.evaluate(
      ([key, id]) => window.localStorage.setItem(key!, id!),
      [`board.organization.${teammate.uid}`, orgId],
    );
    await tess.goto("/organization");
    await expect(tess.getByText("Your role: Visitors")).toBeVisible();
    await tess.getByRole("tab", { name: "Members" }).click();
    await expect(tess.getByRole("list", { name: "Members" })).toBeVisible();
    await expect(tess.getByLabel("Email address to add")).toHaveCount(0);
    await expect(tess.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  });

  test("hands the organization over, leaving its maker an admin", async ({
    page,
    request,
    testUser,
    teammate,
    leftovers,
  }) => {
    const orgId = await seedOrganization(request, testUser.uid, {
      name: "Acme Robotics",
      members: { [teammate.uid]: "member" },
    });
    leftovers.push(`organizations/${orgId}`);
    await openSettingsIn(page, testUser.uid, orgId);
    await signInFromSignInPage(page, testUser);
    await goToSettings(page);

    await chooseOption(page, "New owner", "Tess Teammate");
    await holdToConfirm(page, page.getByRole("button", { name: "Hold to hand over" }), () =>
      expect(page.getByText("Your role: Admin")).toBeVisible(),
    );

    expect(await readDocument(request, `organizations/${orgId}`)).toMatchObject({
      ownerId: teammate.uid,
    });
    expect(
      await readDocument(request, `organizations/${orgId}/members/${teammate.uid}`),
    ).toMatchObject({ role: "owner" });
    // An admin can leave, as the owner couldn't.
    await expect(page.getByRole("button", { name: "Hold to leave Acme Robotics" })).toBeEnabled();
  });

  test("lets a member leave, and the owner delete, but neither their only organization", async ({
    page,
    pageAs,
    request,
    testUser,
    teammate,
    leftovers,
  }) => {
    const orgId = await seedOrganization(request, testUser.uid, {
      name: "Acme Robotics",
      members: { [teammate.uid]: "member" },
    });
    leftovers.push(`organizations/${orgId}`, `deletedOrganizations/${orgId}`);

    // The teammate leaves.
    const tess = await pageAs(teammate);
    await tess.evaluate(
      ([key, id]) => window.localStorage.setItem(key!, id!),
      [`board.organization.${teammate.uid}`, orgId],
    );
    await tess.goto("/organization");
    await holdToConfirm(
      tess,
      tess.getByRole("button", { name: "Hold to leave Acme Robotics" }),
      () => expect(tess).toHaveURL(/\/$/),
    );
    await expect
      .poll(() => readDocument(request, `organizations/${orgId}/members/${teammate.uid}`))
      .toBeUndefined();
    // Their own organization, now their only one, stays with them.
    await expect(tess.getByRole("button", { name: /^Account menu/ })).toHaveAccessibleName(
      "Account menu, in Tess's organization",
    );
    await tess.goto("/organization");
    await expect(tess.getByText(/your only organization, so you can't delete it/i)).toBeVisible();
    await expect(tess.getByRole("button", { name: /^Hold to delete/ })).toBeDisabled();

    // The owner deletes it.
    await openSettingsIn(page, testUser.uid, orgId);
    await signInFromSignInPage(page, testUser);
    await goToSettings(page);
    await holdToConfirm(
      page,
      page.getByRole("button", { name: "Hold to delete Acme Robotics" }),
      () => expect(page).toHaveURL(/\/$/),
    );
    await expect.poll(() => readDocument(request, `deletedOrganizations/${orgId}`)).toBeDefined();
    expect(await readDocument(request, `organizations/${orgId}`)).toBeUndefined();
    await expect(page.getByRole("button", { name: /^Account menu/ })).toHaveAccessibleName(
      "Account menu, in Test's organization",
    );
  });
});
