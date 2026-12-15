/**
 * A task's life on the board as its History tab tells it, and archiving, which is part of that
 * life: a board's archive lists take the tasks that are finished with, show only a faded glimpse of
 * the latest, and give a task back when it is moved out again.
 */
import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import { selectLabelledOption } from "../fixtures/util";
import {
  closeDialog,
  listColumn,
  onlyTask,
  openTab,
  openTask,
  readTask,
  taskCard,
} from "./task-dialog";

test.describe("Task archive and history", () => {
  test("archives a task into an archive list, shows it faded there, and restores it", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [
        { title: "To Do", tasks: [{ title: "Close the old account" }] },
        { title: "Archive" },
      ],
      archivalListTitles: ["Archive"],
    });
    const task = onlyTask(board);
    const archive = board.lists[1]!;
    await page.goto(`/board/${board.boardId}`);
    await expect(listColumn(page, "To Do").getByText("1/20")).toBeVisible();

    const dialog = await openTask(page, task.title);
    await selectLabelledOption(dialog, page, "List", "Archive");
    await expect(dialog.getByRole("combobox", { name: "List" })).toHaveText("Archive");
    await expect
      .poll(async () => {
        const stored = await readTask(request, board, task.id);
        return [stored?.listId, stored?.archive, stored?.archivedAt instanceof Date];
      })
      .toEqual([archive.id, true, true]);

    await closeDialog(page);
    // An archived task no longer counts towards its old list, and is glimpsed in the archive.
    await expect(listColumn(page, "To Do").getByText("No tasks yet")).toBeVisible();
    await expect(listColumn(page, "To Do").getByText("0/20")).toBeVisible();
    await expect(
      listColumn(page, "Archive").getByRole("button", { name: `Open task ${task.title}` }),
    ).toBeVisible();

    // It still opens from the archive, and goes back to a working list from there.
    const reopened = await openTask(page, task.title);
    await selectLabelledOption(reopened, page, "List", "To Do");
    await expect
      .poll(async () => {
        const stored = await readTask(request, board, task.id);
        return [stored?.listId, stored?.archive, stored?.archivedAt];
      })
      .toEqual([board.lists[0]!.id, false, null]);

    const history = await openTab(reopened, "History");
    await expect(history.getByText(`${testUser.name} archived to Archive`)).toBeVisible();
    await expect(history.getByText(`${testUser.name} restored to To Do`)).toBeVisible();

    await closeDialog(page);
    await expect(
      listColumn(page, "To Do").getByRole("button", { name: `Open task ${task.title}` }),
    ).toBeVisible();
    await expect(listColumn(page, "Archive").getByText("No tasks yet")).toBeVisible();
  });

  test("records who changed what in a task's history", async ({
    request,
    testUser,
    teammate,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Hire a designer" }] }, { title: "Doing" }],
      labels: [{ name: "Hiring", color: "#8B5CF6" }],
      collaborators: [teammate.uid],
    });
    const task = onlyTask(board);
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    const history = await openTab(dialog, "History");
    // A task starts with a record of who made it.
    await expect(history.getByText(`${testUser.name} created this task`)).toBeVisible();

    await openTab(dialog, "Details");
    await dialog.getByRole("button", { name: "Edit labels" }).click();
    await dialog
      .getByRole("button")
      .filter({ has: page.getByRole("checkbox", { name: "Toggle label Hiring" }) })
      .click();
    await dialog.getByRole("button", { name: "Edit assignees" }).click();
    await dialog
      .getByRole("button")
      .filter({ has: page.getByRole("checkbox", { name: `Assign ${teammate.name}` }) })
      .click();
    await expect
      .poll(async () => (await readTask(request, board, task.id))?.assignedTo)
      .toEqual([teammate.uid]);
    await selectLabelledOption(dialog, page, "List", "Doing");
    await expect
      .poll(async () => (await readTask(request, board, task.id))?.listId)
      .toBe(board.lists[1]!.id);
    await dialog.getByRole("heading", { name: task.title }).click();
    await dialog.getByRole("textbox", { name: "Title" }).fill("Hire a product designer");
    await dialog.getByRole("textbox", { name: "Title" }).press("Enter");

    await openTab(dialog, "History");
    await expect(history.getByText(`${testUser.name} added label Hiring`)).toBeVisible();
    await expect(history.getByText(`${testUser.name} assigned ${teammate.name}`)).toBeVisible();
    await expect(history.getByText(`${testUser.name} moved from To Do to Doing`)).toBeVisible();
    await expect(history.getByText(`${testUser.name} changed title`)).toBeVisible();

    // Taking the label off is recorded too.
    await openTab(dialog, "Details");
    await dialog
      .getByRole("button")
      .filter({ has: page.getByRole("checkbox", { name: "Toggle label Hiring" }) })
      .click();
    await openTab(dialog, "History");
    await expect(history.getByText(`${testUser.name} removed label Hiring`)).toBeVisible();

    await closeDialog(page);
    await expect(taskCard(page, "Hire a product designer")).toBeVisible();
  });
});
