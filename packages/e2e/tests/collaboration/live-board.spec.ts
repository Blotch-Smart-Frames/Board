/**
 * Two people working on one board at once. What either does shows on the other's screen while
 * they watch, without a reload, which is the point of sharing a board rather than a snapshot of
 * it. Each person has a browser of their own, so nothing passes between them but Firestore.
 */
import { type List, type Task } from "@blotch/model";

import { queryDocuments, readDocument } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import { getDialog, selectLabelledOption } from "../fixtures/util";
import { listColumn, taskCard, waitForBoard } from "./board-page";

test.describe("Working on a shared board", () => {
  test("shows each person's changes to the other as they happen", async ({
    authenticatedPage: page,
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do" }, { title: "In Progress" }, { title: "Done" }],
      collaborators: [teammate.uid],
    });

    await page.goto(`/board/${board.boardId}`);
    await waitForBoard(page);
    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/board/${board.boardId}`);
    await waitForBoard(teammatePage);

    // The owner adds a task; the teammate sees it arrive.
    await listColumn(page, "To Do").getByRole("button", { name: "Add a task" }).click();
    await page.getByRole("textbox", { name: "Task title" }).fill("Draft the agenda");
    await page.getByRole("textbox", { name: "Task title" }).press("Enter");
    await expect(taskCard(listColumn(page, "To Do"), "Draft the agenda")).toBeVisible();
    await expect(taskCard(listColumn(teammatePage, "To Do"), "Draft the agenda")).toBeVisible();

    // The teammate moves it on; the owner sees it move.
    await taskCard(teammatePage, "Draft the agenda").click();
    const detail = getDialog(teammatePage);
    await selectLabelledOption(detail, teammatePage, "List", "Done");
    await detail.getByRole("button", { name: "Close" }).first().click();
    await expect(detail).toHaveCount(0);
    await expect(taskCard(listColumn(page, "Done"), "Draft the agenda")).toBeVisible();
    await expect(taskCard(listColumn(page, "To Do"), "Draft the agenda")).toHaveCount(0);

    // The teammate renames a list; the owner sees the new name.
    await teammatePage.getByRole("button", { name: "Rename list In Progress" }).click();
    const title = teammatePage.getByRole("textbox", { name: "List title" });
    await title.fill("Doing");
    await title.press("Enter");
    await expect(page.getByRole("button", { name: "Rename list Doing" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Rename list In Progress" })).toHaveCount(0);

    // Both people's changes are the board's now, whoever made them.
    const [task] = await queryDocuments<Task>(
      request,
      "tasks",
      [{ fieldPath: "title", op: "EQUAL", value: "Draft the agenda" }],
      { parent: `boards/${board.boardId}` },
    );
    expect(task?.data).toMatchObject({ createdBy: testUser.uid, listId: board.lists[2]?.id });
    const renamed = await readDocument<List>(
      request,
      `boards/${board.boardId}/lists/${board.lists[1]?.id}`,
    );
    expect(renamed?.title).toBe("Doing");
  });

  test("shows the teammate's new task to the owner, too", async ({
    authenticatedPage: page,
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const board = await seedBoard(request, testUser.uid, { collaborators: [teammate.uid] });

    await page.goto(`/board/${board.boardId}`);
    await waitForBoard(page);
    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/board/${board.boardId}`);

    await listColumn(teammatePage, "In Progress")
      .getByRole("button", { name: "Add a task" })
      .click();
    await teammatePage.getByRole("textbox", { name: "Task title" }).fill("Order the badges");
    await teammatePage.getByRole("textbox", { name: "Task title" }).press("Enter");

    await expect(taskCard(listColumn(page, "In Progress"), "Order the badges")).toBeVisible();
    const [task] = await queryDocuments<Task>(
      request,
      "tasks",
      [{ fieldPath: "title", op: "EQUAL", value: "Order the badges" }],
      { parent: `boards/${board.boardId}` },
    );
    expect(task?.data.createdBy).toBe(teammate.uid);
  });
});
