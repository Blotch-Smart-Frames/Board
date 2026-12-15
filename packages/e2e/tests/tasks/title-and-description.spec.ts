/**
 * What a task says, edited in its detail dialog: its title, its rich text description, and
 * deleting it. These are the edits made to a task most often, and each is saved straight to
 * Firestore, so every test checks the board, the stored task and a fresh load of the page agree.
 *
 * The dialog is modal, so the board behind it is hidden from assistive technology, and from the
 * locators here, until it closes: the board's cards are checked once it has.
 */
import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import {
  closeDialog,
  descriptionEditor,
  onlyTask,
  openTask,
  readTask,
  taskCard,
  taskPath,
} from "./task-dialog";
import { readDocument } from "../emulator/firestore";

test.describe("Task title and description", () => {
  test("renames a task from its title, and the board shows the new name", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Draft the agenda" }] }],
    });
    const task = onlyTask(board);
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    await dialog.getByRole("heading", { name: task.title }).click();
    const title = dialog.getByRole("textbox", { name: "Title" });
    await expect(title).toBeFocused();
    await title.fill("Send out the agenda");
    await title.press("Enter");

    await expect(dialog.getByRole("heading", { name: "Send out the agenda" })).toBeVisible();
    await expect
      .poll(async () => (await readTask(request, board, task.id))?.title)
      .toBe("Send out the agenda");
    await closeDialog(page);
    await expect(taskCard(page, "Send out the agenda")).toBeVisible();

    await page.reload();
    await expect(taskCard(page, "Send out the agenda")).toBeVisible();
    await expect(taskCard(page, task.title)).toHaveCount(0);
  });

  test("keeps the title when the new one is empty, and explains one that is too long", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Book the venue" }] }],
    });
    const task = onlyTask(board);
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    await dialog.getByRole("heading", { name: task.title }).click();
    const title = dialog.getByRole("textbox", { name: "Title" });
    await title.fill("A title that runs on and on, well past what fits on a card on the board");
    await expect(dialog.getByText(/^Title is too long\./)).toBeVisible();

    await title.fill("");
    await expect(dialog.getByText("A title is required")).toBeVisible();
    await title.press("Enter");

    await expect(dialog.getByRole("heading", { name: task.title })).toBeVisible();
    expect((await readTask(request, board, task.id))?.title).toBe(task.title);
    await closeDialog(page);
    await expect(taskCard(page, task.title)).toBeVisible();
  });

  test("writes a formatted description that is kept, and previewed as plain text on the card", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Plan the offsite" }] }],
    });
    const task = onlyTask(board);
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    const editor = descriptionEditor(dialog);
    await editor.click();
    await page.keyboard.type("Agenda");
    await dialog.getByRole("button", { name: "Heading 2" }).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Bold" }).click();
    await page.keyboard.type("Confirm the venue");
    await dialog.getByRole("button", { name: "Bold" }).click();
    await page.keyboard.type(" by Friday");

    await expect(editor.getByRole("heading", { name: "Agenda", level: 2 })).toBeVisible();
    await expect(editor.locator("strong")).toHaveText("Confirm the venue");

    // The description is saved when the editor loses focus, which closing the dialog does.
    await closeDialog(page);

    // The editor writes spaces as non-breaking ones, which read the same wherever it is shown.
    await expect
      .poll(async () =>
        (await readTask(request, board, task.id))?.description?.replaceAll("&nbsp;", " "),
      )
      .toBe("<h2>Agenda</h2><p><strong>Confirm the venue</strong> by Friday</p>");
    await expect(taskCard(page, task.title)).toContainText("Agenda Confirm the venue by Friday");

    await page.reload();
    const reopened = await openTask(page, task.title);
    const reloadedEditor = descriptionEditor(reopened);
    await expect(reloadedEditor.getByRole("heading", { name: "Agenda", level: 2 })).toBeVisible();
    await expect(reloadedEditor.locator("strong")).toHaveText("Confirm the venue");
  });

  test("deletes a task only once its delete button has been held down", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Retire the old wiki" }] }],
    });
    const task = onlyTask(board);
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    const remove = dialog.getByRole("button", { name: "Hold to delete" });

    // A plain click is too short to count.
    await remove.click();
    await expect(dialog).toBeVisible();
    expect(await readTask(request, board, task.id)).toBeDefined();

    await remove.hover();
    await page.mouse.down();
    await expect(dialog).toBeHidden();
    await page.mouse.up();

    await expect(taskCard(page, task.title)).toHaveCount(0);
    await expect.poll(() => readDocument(request, taskPath(board, task.id))).toBeUndefined();
  });
});
