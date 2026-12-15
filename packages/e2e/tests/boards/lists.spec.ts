/**
 * A board's lists: adding one, renaming it from its header, deleting it with its tasks, putting
 * lists in order by dragging or from a list's menu, and the cap on how many tasks one list holds.
 */
import { queryDocuments, readDocument } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import { dragAndDrop, listColumn, listTitles, storedListTitles, taskCard } from "./board-page";

test.describe("Lists", () => {
  test("adds a list at the end of the board", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid);
    await page.goto(`/board/${board.boardId}`);
    await expect.poll(() => listTitles(page)).toEqual(["To Do", "In Progress", "Done"]);

    await page.getByRole("button", { name: "Add another list" }).click();
    const title = page.getByRole("textbox", { name: "List title" });
    // A list needs a title before it can be added.
    await expect(page.getByRole("button", { name: "Add list" })).toBeDisabled();
    await title.fill("Review");
    await page.getByRole("button", { name: "Add list" }).click();

    await expect.poll(() => listTitles(page)).toEqual(["To Do", "In Progress", "Done", "Review"]);
    await expect(listColumn(page, "Review").getByText("No tasks yet")).toBeVisible();
    await expect
      .poll(() => storedListTitles(request, board.boardId))
      .toEqual(["To Do", "In Progress", "Done", "Review"]);
  });

  test("renames a list from its header, and Escape leaves the title as it was", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid);
    await page.goto(`/board/${board.boardId}`);

    await page.getByRole("button", { name: "Rename list In Progress", exact: true }).click();
    const field = page.getByRole("textbox", { name: "List title" });
    await expect(field).toHaveValue("In Progress");
    await field.fill("Doing");
    await field.press("Enter");

    await expect.poll(() => listTitles(page)).toEqual(["To Do", "Doing", "Done"]);
    await expect
      .poll(() => storedListTitles(request, board.boardId))
      .toEqual(["To Do", "Doing", "Done"]);

    // Escape abandons an edit.
    await page.getByRole("button", { name: "Rename list Doing", exact: true }).click();
    await field.fill("Something else");
    await field.press("Escape");
    await expect.poll(() => listTitles(page)).toEqual(["To Do", "Doing", "Done"]);

    // The list's menu edits the title too.
    await listColumn(page, "Done").getByRole("button", { name: "List options" }).click();
    await page.getByRole("menuitem", { name: "Edit title" }).click();
    await field.fill("Shipped");
    await field.press("Enter");

    await page.reload();
    await expect.poll(() => listTitles(page)).toEqual(["To Do", "Doing", "Shipped"]);
  });

  test("deletes a list along with its tasks", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [
        { title: "Keep", tasks: [{ title: "Stays put" }] },
        { title: "Scrap", tasks: [{ title: "Goes with it" }, { title: "Also goes" }] },
      ],
    });
    const [kept, scrapped] = board.lists;
    await page.goto(`/board/${board.boardId}`);
    await expect(taskCard(page, "Goes with it")).toBeVisible();

    await listColumn(page, "Scrap").getByRole("button", { name: "List options" }).click();
    await page.getByRole("menuitem", { name: "Delete list" }).click();

    await expect.poll(() => listTitles(page)).toEqual(["Keep"]);
    await expect(taskCard(page, "Goes with it")).toHaveCount(0);
    await expect(taskCard(page, "Stays put")).toBeVisible();
    await expect
      .poll(() => readDocument(request, `boards/${board.boardId}/lists/${scrapped!.id}`))
      .toBeUndefined();
    const remainingTasks = await queryDocuments<{ title: string }>(request, "tasks", [], {
      parent: `boards/${board.boardId}`,
    });
    expect(remainingTasks.map(({ data }) => data.title)).toEqual(["Stays put"]);
    expect(await readDocument(request, `boards/${board.boardId}/lists/${kept!.id}`)).toBeDefined();
  });

  test("reorders lists by dragging, and the order survives a reload", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid);
    await page.goto(`/board/${board.boardId}`);
    await expect.poll(() => listTitles(page)).toEqual(["To Do", "In Progress", "Done"]);

    await dragAndDrop(
      page,
      listColumn(page, "Done").getByRole("button", { name: "Drag to reorder list" }),
      listColumn(page, "To Do"),
      { at: { x: 0.25, y: 0.5 } },
    );

    await expect.poll(() => listTitles(page)).toEqual(["Done", "To Do", "In Progress"]);
    await expect
      .poll(() => storedListTitles(request, board.boardId))
      .toEqual(["Done", "To Do", "In Progress"]);
    await page.reload();
    await expect.poll(() => listTitles(page)).toEqual(["Done", "To Do", "In Progress"]);
  });

  test("moves a list left and right from its menu", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid);
    await page.goto(`/board/${board.boardId}`);

    // The first list can only go right, and the last only left.
    await listColumn(page, "To Do").getByRole("button", { name: "List options" }).click();
    await expect(page.getByRole("menuitem", { name: "Move left" })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Move right" }).click();
    await expect.poll(() => listTitles(page)).toEqual(["In Progress", "To Do", "Done"]);

    await listColumn(page, "Done").getByRole("button", { name: "List options" }).click();
    await expect(page.getByRole("menuitem", { name: "Move right" })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Move left" }).click();
    await expect.poll(() => listTitles(page)).toEqual(["In Progress", "Done", "To Do"]);

    await expect
      .poll(() => storedListTitles(request, board.boardId))
      .toEqual(["In Progress", "Done", "To Do"]);
  });

  test("counts a list's tasks against its limit, and stops taking new ones once full", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const nineteen = Array.from({ length: 19 }, (_, index) => ({ title: `Task ${index + 1}` }));
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "Busy", tasks: nineteen }, { title: "Quiet" }],
    });
    await page.goto(`/board/${board.boardId}`);
    const busy = listColumn(page, "Busy");
    await expect(busy.getByLabel("19 of 20 tasks")).toHaveText("19/20");
    await expect(listColumn(page, "Quiet").getByLabel("0 of 20 tasks")).toHaveText("0/20");

    await busy.getByRole("button", { name: "Add a task" }).click();
    await busy.getByRole("textbox", { name: "Task title" }).fill("The last one in");
    await busy.getByRole("textbox", { name: "Task title" }).press("Enter");

    await expect(busy.getByLabel("20 of 20 tasks")).toHaveText("20/20");
    await expect(busy.getByRole("status")).toHaveText(
      "List is full. Finish or move a task before adding more.",
    );
    await expect(busy.getByRole("button", { name: "Add a task" })).toHaveCount(0);
    await expect(busy.getByRole("textbox", { name: "Task title" })).toHaveCount(0);
    // Another list still takes tasks.
    await expect(
      listColumn(page, "Quiet").getByRole("button", { name: "Add a task" }),
    ).toBeVisible();
  });
});
