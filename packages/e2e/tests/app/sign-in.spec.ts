/**
 * Signing in with Google, and out again. The Auth emulator plays Google's sign-in popup, so this
 * drives the app's own "Sign in with Google" button end to end.
 */
import { randomUUID } from "node:crypto";

import { signInWithIdp } from "../emulator/auth";
import { readDocument } from "../emulator/firestore";
import { expect, test } from "../fixtures/test-fixtures";
import { mainNav, signInWithGoogle } from "../fixtures/util";

test.describe("Sign in", () => {
  test("shows someone signed out only the sign-in page", async ({ page }) => {
    await page.goto("/rooms");

    await expect(page.getByRole("heading", { name: /^Board/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Terms of Service" })).toHaveAttribute(
      "href",
      "/terms.html",
    );
    await expect(page.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute(
      "href",
      "/privacy.html",
    );
    await expect(mainNav(page)).toHaveCount(0);
  });

  test("signs in with Google and keeps the person's profile for others to find", async ({
    page,
    request,
  }) => {
    // A Google account Board has never seen, so the profile can only come from this sign-in.
    const id = randomUUID();
    const newcomer = {
      sub: `e2e-${id}`,
      email: `Newcomer-${id}@Example.com`,
      name: "Nia Newcomer",
    };
    const { uid } = await signInWithIdp(request, newcomer);
    expect(await readDocument(request, `users/${uid}`)).toBeUndefined();

    await page.goto("/");
    await signInWithGoogle(page, { email: newcomer.email.toLowerCase() });

    await expect(mainNav(page)).toBeVisible();
    await page.getByRole("button", { name: "Account menu" }).click();
    const menu = page.getByRole("menu");
    await expect(menu).toContainText(newcomer.name);

    // Sharing a board or inviting someone to an office finds people by this profile, by their
    // address in lower case.
    await expect
      .poll(() => readDocument<{ email: string; displayName: string }>(request, `users/${uid}`))
      .toMatchObject({ email: newcomer.email.toLowerCase(), displayName: newcomer.name });
  });

  test("stays signed in when the page is reloaded", async ({ authenticatedPage: page }) => {
    await page.reload();

    await expect(mainNav(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in with Google" })).toHaveCount(0);
  });

  test("signs out from the account menu, and stays signed out", async ({
    authenticatedPage: page,
  }) => {
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();

    await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
    await expect(mainNav(page)).toHaveCount(0);

    await page.reload();
    await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
  });
});
