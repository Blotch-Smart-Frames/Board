/**
 * The board settings that change how the board works for everyone on it, rather than who it is
 * shared with: the lists that act as archives. A task moved into an archive list is archived, which
 * hides it from the board, bar a faded peek at the latest few, so a busy board stays quick to load.
 */
import { type Board, type Task } from "@blotch/model";

import { readDocument } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import { getDialog, selectLabelledOption } from "../fixtures/util";
import { listColumn, openBoardSettings, taskCard, waitForBoard } from "./board-page";

test.describe("Board settings", () => {
  test("turns a list into an archive, which archives the tasks moved into it", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Ship the release notes" }] }, { title: "Done" }],
    });
    const doneId = board.lists[1]?.id;
    const taskId = board.lists[0]?.tasks[0]?.id;

    await page.goto(`/board/${board.boardId}`);
    const settings = await openBoardSettings(page);
    const archives = settings.getByRole("combobox");
    await expect(archives).toContainText("Select lists that archive tasks");
    await archives.click();
    await page.locator('[data-state="open"]').getByRole("option", { name: "Done" }).click();
    await page.keyboard.press("Escape");
    await expect(archives).toContainText("Done");
    await expect
      .poll(
        async () =>
          (await readDocument<Board>(request, `boards/${board.boardId}`))?.archivalListIds,
      )
      .toEqual([doneId]);
    await settings.getByRole("button", { name: "Done", exact: true }).click();
    await expect(getDialog(page)).toHaveCount(0);

    // An archive list says so, and keeps no count: it has no limit to fill.
    const done = listColumn(page, "Done");
    await expect(done.getByLabel("Archive list")).toBeVisible();
    await expect(done.getByLabel(/tasks$/)).toHaveCount(0);
    await expect(listColumn(page, "To Do").getByLabel("Archive list")).toHaveCount(0);

    await taskCard(page, "Ship the release notes").click();
    const detail = getDialog(page);
    await selectLabelledOption(detail, page, "List", "Done");
    await detail.getByRole("button", { name: "Close" }).first().click();

    await expect(taskCard(listColumn(page, "To Do"), "Ship the release notes")).toHaveCount(0);
    await expect(taskCard(done, "Ship the release notes")).toBeVisible();
    await expect
      .poll(() => readDocument<Task>(request, `boards/${board.boardId}/tasks/${taskId}`))
      .toMatchObject({ listId: doneId, archive: true, archivedAt: expect.any(Date) });
  });

  test("archives the tasks already in a list that becomes an archive", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do" }, { title: "Done", tasks: [{ title: "Renew the domain" }] }],
    });
    const taskId = board.lists[1]?.tasks[0]?.id;

    await page.goto(`/board/${board.boardId}`);
    await expect(taskCard(listColumn(page, "Done"), "Renew the domain")).toBeVisible();

    const settings = await openBoardSettings(page);
    const archives = settings.getByRole("combobox");
    await archives.click();
    await page.locator('[data-state="open"]').getByRole("option", { name: "Done" }).click();
    await page.keyboard.press("Escape");
    await settings.getByRole("button", { name: "Done", exact: true }).click();
    await expect(getDialog(page)).toHaveCount(0);

    // The archive shows only archived tasks, so the one already in it is archived, not lost.
    const done = listColumn(page, "Done");
    await expect(done.getByLabel("Archive list")).toBeVisible();
    await expect(taskCard(done, "Renew the domain")).toBeVisible();
    await expect
      .poll(() => readDocument<Task>(request, `boards/${board.boardId}/tasks/${taskId}`))
      .toMatchObject({ listId: board.lists[1]?.id, archive: true, archivedAt: expect.any(Date) });

    await taskCard(done, "Renew the domain").click();
    const detail = getDialog(page);
    await detail.getByRole("tab", { name: "History", exact: true }).click();
    await expect(
      detail
        .getByRole("tabpanel", { name: "History" })
        .getByText(`${testUser.name} archived to Done`),
    ).toBeVisible();
  });

  test("stops a list being an archive", async ({ authenticatedPage: page, request, testUser }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do" }, { title: "Done" }],
      archivalListTitles: ["Done"],
    });

    await page.goto(`/board/${board.boardId}`);
    await waitForBoard(page);
    await expect(listColumn(page, "Done").getByLabel("Archive list")).toBeVisible();

    const settings = await openBoardSettings(page);
    const archives = settings.getByRole("combobox");
    await expect(archives).toContainText("Done");
    await archives.click();
    await page.locator('[data-state="open"]').getByRole("option", { name: "Done" }).click();
    await page.keyboard.press("Escape");
    await expect(archives).toContainText("Select lists that archive tasks");
    await settings.getByRole("button", { name: "Done", exact: true }).click();

    await expect(listColumn(page, "Done").getByLabel("Archive list")).toHaveCount(0);
    await expect(listColumn(page, "Done").getByLabel("0 of 20 tasks")).toBeVisible();
    await expect
      .poll(
        async () =>
          (await readDocument<Board>(request, `boards/${board.boardId}`))?.archivalListIds,
      )
      .toEqual([]);
  });
});
