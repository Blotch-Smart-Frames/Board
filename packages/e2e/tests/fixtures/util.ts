/**
 * Helpers for driving the web app.
 */
import { expect, type Locator, type Page, test } from "@playwright/test";

/**
 * Marks the rest of the running test as expected to fail, because what it goes on to assert is
 * broken by a suspected bug. The report lists the test as an expected failure with `description`
 * beside it, and it turns red once the bug is fixed, as a prompt to delete this call.
 *
 * Call it after the steps that prove the test reached the code in question, not at the top: an
 * expected failure cannot tell which assertion failed, so a setup step that broke before this
 * call would otherwise pass for the bug it was meant to prove.
 */
export function expectSuspectedBug(description: string): void {
  test.fail(true, `Suspected bug: ${description}`);
}

/**
 * Locates the modal dialogs currently open on the page.
 *
 * Prefer this over a bare `getByRole("dialog")`: Spartan builds its selects and popovers on an
 * overlay pane that advertises `role="dialog"` as well, and a pane lingers in the DOM for a beat
 * after it closes, so a bare dialog locator can resolve to two elements and fail Playwright's
 * strict mode. Real dialogs are the only ones that are `aria-modal`, so that is the discriminator.
 */
export function getDialog(page: Page): Locator {
  return page.getByRole("dialog").and(page.locator('[aria-modal="true"]'));
}

/**
 * The app's main navigation, which shows once someone is signed in.
 */
export function mainNav(page: Page): Locator {
  return page.getByRole("navigation").filter({ has: page.getByRole("link", { name: "Rooms" }) });
}

/**
 * Signs in through the "Sign in with Google" button the page is showing, as `account`.
 *
 * The button opens Google's sign-in in a popup, which the Auth emulator serves in Google's place:
 * it lists every Google account the emulator holds, and choosing one signs in as it, much as
 * choosing an account on Google's own chooser does. The popup closes itself once the app has the
 * account.
 */
export async function signInWithGoogle(page: Page, account: { readonly email: string }) {
  const popupOpened = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Sign in with Google" }).click();
  const popup = await popupOpened;
  const closed = popup.waitForEvent("close");
  await popup.getByText(account.email, { exact: true }).click();
  await closed;
}

/**
 * Opens the app, signs in as `account` and waits for the app to show its navigation, which it does
 * once the account is signed in.
 */
export async function signInFromSignInPage(
  page: Page,
  account: { readonly email: string },
): Promise<void> {
  await page.goto("/");
  await signInWithGoogle(page, account);
  await expect(mainNav(page)).toBeVisible();
}

/**
 * Picks an option from the select menu named by the field label around it. The option is looked
 * up only in the open menu: a menu just picked from stays in the page while it animates closed.
 */
export async function selectLabelledOption(
  scope: Page | Locator,
  page: Page,
  label: string,
  optionName: string,
): Promise<void> {
  await scope.getByRole("combobox", { name: label, exact: true }).click();
  await page
    .locator('[data-state="open"]')
    .getByRole("option", { name: optionName, exact: true })
    .click();
}

/**
 * A name no other test, in this run or an earlier one on the same stack, has used: for anything
 * a test finds by name in a list other tests' data may share.
 */
export function uniqueName(prefix: string): string {
  return `${prefix} ${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Presses and holds `button`, as the app asks for before anything it can't undo, until `done`
 * resolves, then lets go.
 *
 * The app confirms only once the button has been held for its whole duration, and cancels on an
 * early release, so the hold lasts until the outcome shows rather than for a fixed time. `done`
 * waits on that outcome, such as the deleted row leaving the page.
 */
export async function holdToConfirm(
  page: Page,
  button: Locator,
  done: () => Promise<void>,
): Promise<void> {
  await button.hover();
  await page.mouse.down();
  try {
    await done();
  } finally {
    await page.mouse.up();
  }
}
