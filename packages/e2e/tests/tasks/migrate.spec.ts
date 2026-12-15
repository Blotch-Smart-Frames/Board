/**
 * Moving a task to another board, from the Advanced tab of its detail dialog. A Cloud Function
 * makes the move, as one write across both boards: the task arrives in the chosen list with its
 * comments and history, gains a record of the move, loses the labels that belonged to its old
 * board, and is gone from the board it left.
 */
import { randomUUID } from "node:crypto";

import {
  listDocumentIds,
  queryDocuments,
  readDocument,
  seedDocuments,
} from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import { getDialog } from "../fixtures/util";
import { type StoredTask, listColumn, onlyTask, openTab, openTask, taskPath } from "./task-dialog";

test.describe("Moving a task to another board", () => {
  test("moves a task, with its comments, to a list on another board", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const source = await seedBoard(request, testUser.uid, {
      title: "Marketing",
      lists: [{ title: "To Do", tasks: [{ title: "Brief the agency", commentCount: 1 }] }],
      labels: [{ name: "Campaign", color: "#EC4899" }],
    });
    const task = onlyTask(source);
    const now = new Date();
    await seedDocuments(request, {
      [taskPath(source, task.id)]: {
        ...(await readDocument<Record<string, unknown>>(request, taskPath(source, task.id))),
        labelIds: [source.labels[0]!.id],
      },
      [`${taskPath(source, task.id)}/comments/${randomUUID().replaceAll("-", "")}`]: {
        text: "Send them last year's deck",
        authorId: testUser.uid,
        createdAt: now,
        updatedAt: now,
      },
    });
    const target = await seedBoard(request, testUser.uid, {
      title: "Sales",
      lists: [{ title: "Backlog" }, { title: "This Week" }],
    });
    await page.goto(`/board/${source.boardId}`);

    const dialog = await openTask(page, task.title);
    const advanced = await openTab(dialog, "Advanced");
    const move = advanced.getByRole("button", { name: "Move task" });
    await expect(move).toBeDisabled();

    await advanced.getByRole("combobox", { name: "Target board" }).click();
    await page.getByRole("option", { name: "Sales", exact: true }).click();
    await advanced.getByRole("combobox", { name: "Target list" }).click();
    await page.getByRole("option", { name: "This Week", exact: true }).click();
    await move.click();

    await expect(dialog.getByRole("heading", { name: "Task moved" })).toBeVisible();
    await expect(dialog.getByText("Task moved to Sales.")).toBeVisible();

    // The task now lives on the other board alone, in the list chosen for it.
    await expect.poll(() => readDocument(request, taskPath(source, task.id))).toBeUndefined();
    expect(await listDocumentIds(request, `${taskPath(source, task.id)}/comments`)).toEqual([]);
    const [moved] = await queryDocuments<StoredTask>(
      request,
      "tasks",
      [{ fieldPath: "title", op: "EQUAL", value: task.title }],
      { parent: `boards/${target.boardId}` },
    );
    expect(moved?.data).toMatchObject({
      listId: target.lists[1]!.id,
      labelIds: [],
      commentCount: 1,
      createdBy: testUser.uid,
    });

    await dialog.getByRole("button", { name: "Go to Sales" }).click();
    await expect(getDialog(page)).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/board/${target.boardId}$`));
    await expect(
      listColumn(page, "This Week").getByRole("button", { name: `Open task ${task.title}` }),
    ).toBeVisible();

    const arrived = await openTask(page, task.title);
    await expect(arrived.getByText("Send them last year's deck")).toBeVisible();
    await expect(arrived.getByText("No labels")).toBeVisible();
    const history = await openTab(arrived, "History");
    await expect(
      history.getByText(`${testUser.name} migrated this task from Marketing to Sales`),
    ).toBeVisible();
  });

  test("explains that a task needs another board to move to", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Stay put" }] }],
    });
    const task = onlyTask(board);
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    const advanced = await openTab(dialog, "Advanced");
    await expect(
      advanced.getByText("You need at least one other board to migrate a task."),
    ).toBeVisible();
    await expect(advanced.getByRole("button", { name: "Move task" })).toBeDisabled();
  });
});
