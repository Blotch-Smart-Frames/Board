/**
 * How a task is sorted and who it belongs to, set from its detail dialog: its labels, its
 * assignees, its card color and the list it sits in. Each change is saved as it is made, so the
 * tests check the stored task and the card the board shows once the dialog closes.
 */
import { seedBoard } from "../emulator/seed-board";
import { addToOrganization } from "../emulator/seed-organization";
import { expect, test } from "../fixtures/test-fixtures";
import { selectLabelledOption } from "../fixtures/util";
import { closeDialog, listColumn, onlyTask, openTask, readTask, taskCard } from "./task-dialog";

test.describe("Task labels, assignees, color and list", () => {
  test("labels a task from the board's labels, and the card shows them", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Fix the login bug" }] }],
      labels: [
        { name: "Bug", color: "#EF4444", emoji: "🐛" },
        { name: "Urgent", color: "#F59E0B", emoji: "⚡" },
        { name: "Idea", color: "#3B82F6" },
      ],
    });
    const task = onlyTask(board);
    const labelId = (name: string) => board.labels.find((label) => label.name === name)?.id;
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    await expect(dialog.getByText("No labels")).toBeVisible();
    await dialog.getByRole("button", { name: "Edit labels" }).click();
    const toggle = (name: string) =>
      dialog.getByRole("checkbox", { name: `Toggle label ${name}`, exact: true });
    const pick = (name: string) =>
      dialog.getByRole("button").filter({
        has: page.getByRole("checkbox", { name: `Toggle label ${name}`, exact: true }),
      });

    await pick("Bug").click();
    await expect(toggle("Bug")).toBeChecked();
    await pick("Urgent").click();
    await expect(toggle("Urgent")).toBeChecked();
    await expect(toggle("Idea")).not.toBeChecked();
    await expect
      .poll(async () => (await readTask(request, board, task.id))?.labelIds)
      .toEqual([labelId("Bug"), labelId("Urgent")]);

    await pick("Bug").click();
    await expect(toggle("Bug")).not.toBeChecked();
    await expect
      .poll(async () => (await readTask(request, board, task.id))?.labelIds)
      .toEqual([labelId("Urgent")]);

    // Done editing, the sidebar shows the chosen labels alone.
    await dialog.getByRole("button", { name: "Edit labels" }).click();
    await expect(dialog.getByText("Urgent", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Bug", { exact: true })).toHaveCount(0);

    await closeDialog(page);
    const card = taskCard(page, task.title);
    await expect(card.getByText("Urgent", { exact: true })).toBeVisible();
    await expect(card.getByText("Bug", { exact: true })).toHaveCount(0);
  });

  test("assigns a task to the board's people, and hands it back to its creator", async ({
    request,
    testUser,
    teammate,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Review the pull request" }] }],
      collaborators: [teammate.uid],
    });
    await addToOrganization(request, testUser.uid, teammate.uid);
    const task = onlyTask(board);
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    await expect(dialog.getByText("No assignees")).toBeVisible();
    await dialog.getByRole("button", { name: "Edit assignees" }).click();
    const assign = (name: string) =>
      dialog.getByRole("checkbox", { name: `Assign ${name}`, exact: true });
    const pick = (name: string) =>
      dialog.getByRole("button").filter({
        has: page.getByRole("checkbox", { name: `Assign ${name}`, exact: true }),
      });

    // Everyone on the board can be assigned: its owner and the people it is shared with.
    await expect(assign(testUser.name)).toBeVisible();
    await pick(teammate.name).click();
    await expect(assign(teammate.name)).toBeChecked();
    await pick(testUser.name).click();
    await expect(assign(testUser.name)).toBeChecked();
    await expect
      .poll(async () => (await readTask(request, board, task.id))?.assignedTo)
      .toEqual([teammate.uid, testUser.uid]);

    await closeDialog(page);
    // Each assignee is shown by their initials on the card.
    const card = taskCard(page, task.title);
    await expect(card.getByText("TT", { exact: true })).toBeVisible();
    await expect(card.getByText("TU", { exact: true })).toBeVisible();

    const reopened = await openTask(page, task.title);
    await reopened.getByRole("button", { name: "Hand back" }).click();
    await expect
      .poll(async () => (await readTask(request, board, task.id))?.assignedTo)
      .toEqual([testUser.uid]);
    await closeDialog(page);
    await expect(card.getByText("TU", { exact: true })).toBeVisible();
    await expect(card.getByText("TT", { exact: true })).toHaveCount(0);
  });

  test("colors a task's card, and clears the color again", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Order the banners" }] }],
    });
    const task = onlyTask(board);
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    const colors = dialog.getByRole("radiogroup", { name: "Card color" });
    await expect(colors.getByRole("radio", { checked: true })).toHaveCount(0);

    await colors.getByRole("radio", { name: "#3B82F6" }).click();
    await expect(colors.getByRole("radio", { name: "#3B82F6" })).toBeChecked();
    await expect.poll(async () => (await readTask(request, board, task.id))?.color).toBe("#3B82F6");

    await dialog.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(colors.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect.poll(async () => (await readTask(request, board, task.id))?.color).toBeNull();
  });

  test("moves a task to another list from its list select", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [
        { title: "To Do", tasks: [{ title: "Write the release notes" }] },
        { title: "In Progress", tasks: [{ title: "Tag the release" }] },
        { title: "Done" },
      ],
    });
    const task = board.lists[0]!.tasks[0]!;
    const inProgress = board.lists[1]!;
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    await expect(dialog.getByRole("combobox", { name: "List" })).toHaveText("To Do");
    await selectLabelledOption(dialog, page, "List", "In Progress");
    await expect(dialog.getByRole("combobox", { name: "List" })).toHaveText("In Progress");

    // Moved to the end of the list it joins.
    await expect
      .poll(async () => (await readTask(request, board, task.id))?.listId)
      .toBe(inProgress.id);
    const moved = await readTask(request, board, task.id);
    const alreadyThere = await readTask(request, board, inProgress.tasks[0]!.id);
    expect(moved!.order > alreadyThere!.order).toBe(true);

    await closeDialog(page);
    await expect(
      listColumn(page, "In Progress").getByRole("button", { name: /^Open task / }),
    ).toHaveText([/Tag the release/, /Write the release notes/]);
    await expect(listColumn(page, "To Do").getByText("No tasks yet")).toBeVisible();
  });
});
