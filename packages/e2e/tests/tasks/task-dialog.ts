/**
 * Finds the parts of a board and of the task detail dialog that the task specs act on.
 */
import { type Task } from "@blotch/model";
import { type APIRequestContext, expect, type Locator, type Page } from "@playwright/test";

import { readDocument } from "../emulator/firestore";
import { type SeedData } from "../emulator/firestore-value";
import { type SeededBoard } from "../emulator/seed-board";
import { getDialog } from "../fixtures/util";

/**
 * A task as the emulator returns it, timestamps as `Date`s.
 */
export type StoredTask = SeedData<Omit<Task, "id">>;

/**
 * The card a task shows on the board, which opens the task when clicked.
 */
export function taskCard(page: Page, title: string): Locator {
  return page.getByRole("button", { name: `Open task ${title}`, exact: true });
}

/**
 * A list's column on the board, found by its title.
 */
export function listColumn(page: Page, title: string): Locator {
  return page
    .locator("app-list-column")
    .filter({ has: page.getByRole("button", { name: `Rename list ${title}`, exact: true }) });
}

/**
 * Opens a task from its card and resolves to the dialog, once it shows the task.
 */
export async function openTask(page: Page, title: string): Promise<Locator> {
  await taskCard(page, title).click();
  const dialog = getDialog(page);
  await expect(dialog.getByRole("heading", { name: title, exact: true })).toBeVisible();
  return dialog;
}

/**
 * Opens one of the dialog's tabs and waits for it to show.
 */
export async function openTab(
  dialog: Locator,
  name: "Details" | "Sprint" | "History" | "Advanced",
): Promise<Locator> {
  await dialog.getByRole("tab", { name, exact: true }).click();
  const panel = dialog.getByRole("tabpanel", { name, exact: true });
  await expect(panel).toBeVisible();
  return panel;
}

/**
 * The rich text editor a task's description is written in. The editable region carries the
 * field's name, but no role of its own.
 */
export function descriptionEditor(dialog: Locator): Locator {
  return dialog.getByLabel("Description", { exact: true }).and(dialog.locator("[contenteditable]"));
}

/**
 * Closes the dialog from its footer, as someone finished with the task would.
 */
export async function closeDialog(page: Page): Promise<void> {
  const dialog = getDialog(page);
  await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(dialog).toBeHidden();
}

/**
 * Where a seeded task is kept.
 */
export function taskPath(board: SeededBoard, taskId: string): string {
  return `boards/${board.boardId}/tasks/${taskId}`;
}

/**
 * The only task of a board seeded with one.
 */
export function onlyTask(board: SeededBoard): { readonly id: string; readonly title: string } {
  const task = board.lists.flatMap((list) => list.tasks)[0];
  if (!task) throw new Error("The board was seeded without a task.");
  return task;
}

/**
 * Reads a task as the emulator holds it now.
 */
export function readTask(
  request: APIRequestContext,
  board: SeededBoard,
  taskId: string,
): Promise<StoredTask | undefined> {
  return readDocument<StoredTask>(request, taskPath(board, taskId));
}
