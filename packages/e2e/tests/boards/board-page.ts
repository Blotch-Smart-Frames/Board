/**
 * Helpers for the board page: its sidebar of boards, its lists and the cards in them.
 */
import { type APIRequestContext, type Locator, type Page } from "@playwright/test";

import { assertOk, firestoreAdmin, queryDocuments } from "../emulator/firestore";
import { expect } from "../fixtures/test-fixtures";
import { expectSuspectedBug, getDialog } from "../fixtures/util";

/**
 * The sidebar's list of boards, folders included.
 */
export function boardsNav(page: Page): Locator {
  return page.getByRole("navigation", { name: "Boards" });
}

/**
 * The titles of the boards in the sidebar, top to bottom, folders' boards included.
 */
export function sidebarBoardTitles(page: Page): Promise<string[]> {
  return boardsNav(page).getByRole("link").allInnerTexts();
}

/**
 * Opens the menu beside a board in the sidebar and picks `item` from it.
 */
export async function chooseBoardOption(page: Page, boardTitle: string, item: string) {
  await page.getByRole("button", { name: `Options for ${boardTitle}`, exact: true }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

/**
 * A list on the board, found by its title. A list has no landmark of its own, so it is found as
 * the column whose header renames that title.
 */
export function listColumn(page: Page, title: string): Locator {
  return page
    .locator("app-list-column")
    .filter({ has: page.getByRole("button", { name: `Rename list ${title}`, exact: true }) });
}

/**
 * The titles of the board's lists, left to right.
 */
export async function listTitles(page: Page): Promise<string[]> {
  const headers = page.locator("app-list-column").getByRole("button", { name: /^Rename list / });
  return (await headers.allInnerTexts()).map((title) => title.trim());
}

/**
 * The card of a task, wherever on the board it is.
 */
export function taskCard(scope: Page | Locator, title: string): Locator {
  return scope.getByRole("button", { name: `Open task ${title}`, exact: true });
}

/**
 * The titles of the cards in a list, top to bottom.
 */
export async function cardTitles(list: Locator): Promise<string[]> {
  const cards = list.getByRole("button", { name: /^Open task / });
  return (await cards.locator("h3").allInnerTexts()).map((title) => title.trim());
}

/**
 * Drags `source` and drops it over `target`, the way a person does with a mouse.
 *
 * The board's drag and drop starts a drag only once the pointer has moved a few pixels with the
 * button held, and decides where an item lands from the pointer's position as it moves, so the
 * pointer is moved in small steps rather than jumped to the drop point.
 *
 * An item that enters another list over a card goes in above that card, and one that enters below
 * every card goes in at the end, so a drop at the end of another list aims at {@link listDropZone}
 * with `at: "end"`.
 *
 * @param at - Where over `target` to let go: as fractions of its width and height, or `"end"` for
 *   just inside its bottom edge.
 */
export async function dragAndDrop(
  page: Page,
  source: Locator,
  target: Locator,
  { at = { x: 0.5, y: 0.5 } }: { readonly at?: DropPoint } = {},
): Promise<void> {
  await source.scrollIntoViewIfNeeded();
  const from = await boxOf(source);
  const startX = from.x + from.width / 2;
  const startY = from.y + from.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 8, startY + 8, { steps: 4 });

  // The target is measured once the drag has started, when the dragged item has left a gap.
  const to = await boxOf(target);
  const endX = to.x + to.width * (at === "end" ? 0.5 : at.x);
  const endY = at === "end" ? to.y + to.height - 3 : to.y + to.height * at.y;
  if (at === "end") {
    // Come up into the list from below it, so the item enters past every card rather than
    // beside one of them on the way.
    await page.mouse.move(endX, to.y + to.height + 24, { steps: 20 });
  }
  await page.mouse.move(endX, endY, { steps: 20 });
  // A last small move lets the drop list settle on the position under the pointer.
  await page.mouse.move(endX, endY + 1, { steps: 2 });
  await page.mouse.up();
}

type DropPoint = { readonly x: number; readonly y: number } | "end";

/**
 * The part of a list that takes dropped cards: its cards and the gap around them.
 */
export function listDropZone(page: Page, listId: string): Locator {
  return page.locator(`[id="${listId}"]`);
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`${locator} is not on screen`);
  return box;
}

type OrderedDocument = { readonly title: string; readonly order: string };

/**
 * The titles of a board's lists as Firestore orders them.
 */
export async function storedListTitles(
  request: APIRequestContext,
  boardId: string,
): Promise<string[]> {
  const lists = await queryDocuments<OrderedDocument>(request, "lists", [], {
    parent: `boards/${boardId}`,
  });
  return byOrder(lists.map(({ data }) => data)).map(({ title }) => title);
}

/**
 * The titles of the tasks in one of a board's lists as Firestore orders them, archived ones left out.
 */
export async function storedTaskTitles(
  request: APIRequestContext,
  boardId: string,
  listId: string,
): Promise<string[]> {
  const tasks = await queryDocuments<OrderedDocument & { archive: boolean }>(
    request,
    "tasks",
    [
      { fieldPath: "listId", op: "EQUAL", value: listId },
      { fieldPath: "archive", op: "EQUAL", value: false },
    ],
    { parent: `boards/${boardId}` },
  );
  return byOrder(tasks.map(({ data }) => data)).map(({ title }) => title);
}

/**
 * Sorts by fractional order key, compared as the app compares them: by code unit, not by locale.
 */
function byOrder<T extends { readonly order: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
}

/**
 * Changes fields of a seeded task straight in Firestore, for a test that needs it to refer to
 * something seeded alongside it, such as a label, whose id is only known once both exist.
 */
export async function updateTask(
  request: APIRequestContext,
  boardId: string,
  taskId: string,
  fields: Record<string, unknown>,
): Promise<void> {
  const response = await firestoreAdmin(request).update(
    `boards/${boardId}/tasks/${taskId}`,
    fields,
  );
  await assertOk(response, `update task ${taskId}`);
}

/**
 * Checks that letting go of a dragged card left it closed, rather than opening its task dialog
 * over the board. Call it once the drop has been saved: by then, a dialog the drop opened is on
 * screen.
 */
export async function expectDropLeftCardClosed(page: Page, browserName: string): Promise<void> {
  if (browserName === "firefox") {
    expectSuspectedBug(
      "In Firefox, letting go of a dragged card also clicks it, which opens the task's dialog " +
        "over the board",
    );
  }
  expect(await getDialog(page).count(), "a task dialog opened as the card was dropped").toBe(0);
}
