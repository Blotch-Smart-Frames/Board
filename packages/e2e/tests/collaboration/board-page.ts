/**
 * Locators for the parts of the board page that sharing touches.
 */
import { expect, type Locator, type Page } from "@playwright/test";

import { getDialog } from "../fixtures/util";

/**
 * The sidebar's list of the boards the signed-in person can open.
 */
export function boardsNav(page: Page): Locator {
  return page.getByRole("navigation", { name: "Boards" });
}

/**
 * The link to a board in the sidebar.
 */
export function boardLink(page: Page, title: string): Locator {
  return boardsNav(page).getByRole("link", { name: title, exact: true });
}

/**
 * A list's column on the kanban board, found by the list's title.
 */
export function listColumn(page: Page, title: string): Locator {
  return page.locator("app-list-column").filter({
    has: page.getByRole("button", { name: `Rename list ${title}`, exact: true }),
  });
}

/**
 * A task's card, wherever it is on the board or within `scope`.
 */
export function taskCard(scope: Page | Locator, title: string): Locator {
  return scope.getByRole("button", { name: `Open task ${title}`, exact: true });
}

/**
 * Waits for the board on screen to finish loading, which it has once its kanban shows.
 */
export async function waitForBoard(page: Page): Promise<void> {
  await expect(page.getByRole("button", { name: "Add another list" })).toBeVisible();
}

/**
 * Opens the settings of the board on screen from the gear beside its title, and resolves to the
 * dialog.
 *
 * The gear shows as soon as a board's page opens, but its dialog only once the board has loaded,
 * so this waits for the board first.
 */
export async function openBoardSettings(page: Page): Promise<Locator> {
  await waitForBoard(page);
  await page.getByRole("button", { name: "Board settings" }).click();
  const dialog = getDialog(page);
  await expect(dialog.getByRole("heading", { name: "Board settings" })).toBeVisible();
  return dialog;
}

/**
 * Opens the options menu beside a board in the sidebar, and resolves to the menu.
 */
export async function openBoardOptions(page: Page, title: string): Promise<Locator> {
  await page.getByRole("button", { name: `Options for ${title}`, exact: true }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  return menu;
}
