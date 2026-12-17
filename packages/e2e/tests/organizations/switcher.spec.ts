/**
 * Switching between someone's organizations from the account menu, and making a new one there.
 */
import { type Page } from "@playwright/test";

import { queryDocuments, readDocument } from "../emulator/firestore";
import { seedOrganization } from "../emulator/seed-organization";
import { expect, test } from "../fixtures/test-fixtures";
import { getDialog, signInFromSignInPage } from "../fixtures/util";

/** The button that opens the account menu, named for the organization being worked in. */
const accountButton = (page: Page) => page.getByRole("button", { name: /^Account menu/ });

/** Errors the app logs, gathered so a test can say none were about the transition. */
function consoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

test.describe("Switching organization", () => {
  test("lists someone's organizations, and switches to another with the transition", async ({
    page,
    request,
    testUser,
    teammate,
    leftovers,
  }) => {
    const orgId = await seedOrganization(request, teammate.uid, {
      name: "Acme Robotics",
      color: "#ef4444",
      members: { [testUser.uid]: "member" },
    });
    leftovers.push(`organizations/${orgId}`);
    const errors = consoleErrors(page);
    await signInFromSignInPage(page, testUser);

    // Someone starts in the organization of their own.
    await expect(accountButton(page)).toHaveAccessibleName("Account menu, in Test's organization");
    await accountButton(page).click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitemradio")).toHaveText([
      /Acme Robotics/,
      /Test's organization/,
    ]);
    await expect(menu.getByRole("menuitemradio", { name: /Test's organization/ })).toBeChecked();

    // The mark turns over in 3D where the browser has WebGL 2, and fades to the
    // new name where it hasn't, as in Firefox on CI's runners.
    const webgl2 = await page.evaluate(
      () => document.createElement("canvas").getContext("webgl2") !== null,
    );
    await menu.getByRole("menuitemradio", { name: /Acme Robotics/ }).click();

    const transition = page.getByTestId("org-transition");
    await expect(transition).toBeVisible();
    await expect(
      webgl2 ? transition.locator("canvas") : transition.getByText("Acme Robotics"),
    ).toBeVisible();
    await expect(transition).toBeHidden();
    await expect(accountButton(page)).toHaveAccessibleName("Account menu, in Acme Robotics");
    expect(errors.filter((error) => error.includes("organization transition"))).toEqual([]);

    // The choice is remembered.
    await page.reload();
    await expect(accountButton(page)).toHaveAccessibleName("Account menu, in Acme Robotics");
  });

  test("switches with a plain fade for someone who asks for less motion", async ({
    page,
    request,
    testUser,
    teammate,
    leftovers,
  }) => {
    const orgId = await seedOrganization(request, teammate.uid, {
      name: "Acme Robotics",
      members: { [testUser.uid]: "member" },
    });
    leftovers.push(`organizations/${orgId}`);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signInFromSignInPage(page, testUser);

    await accountButton(page).click();
    await page.getByRole("menuitemradio", { name: /Acme Robotics/ }).click();

    const transition = page.getByTestId("org-transition");
    await expect(transition.getByText("Acme Robotics")).toBeVisible();
    await expect(transition.locator("canvas")).toHaveCount(0);
    await expect(transition).toBeHidden();
    await expect(accountButton(page)).toHaveAccessibleName("Account menu, in Acme Robotics");
  });

  test("makes a new organization, owned by its maker, and switches to it", async ({
    page,
    request,
    testUser,
    leftovers,
  }) => {
    await signInFromSignInPage(page, testUser);

    await accountButton(page).click();
    await page.getByRole("menuitem", { name: "New organization" }).click();
    const dialog = getDialog(page);
    await dialog.getByLabel("Name").fill("Harbor Labs");
    await dialog.getByRole("radio", { name: "Teal" }).click();
    await dialog.getByRole("button", { name: "Create" }).click();

    await expect(dialog).toBeHidden();
    await expect(accountButton(page)).toHaveAccessibleName("Account menu, in Harbor Labs");

    const [made] = await queryDocuments<{ color: string }>(request, "organizations", [
      { fieldPath: "ownerId", op: "EQUAL", value: testUser.uid },
      { fieldPath: "name", op: "EQUAL", value: "Harbor Labs" },
    ]);
    expect(made).toBeDefined();
    leftovers.push(made!.path);
    expect(made!.data.color).toBe("#14b8a6");
    expect(await readDocument(request, `${made!.path}/members/${testUser.uid}`)).toMatchObject({
      role: "owner",
      addedBy: null,
    });

    await accountButton(page).click();
    await expect(page.getByRole("menuitemradio")).toHaveText([
      /Harbor Labs/,
      /Test's organization/,
    ]);
  });
});
