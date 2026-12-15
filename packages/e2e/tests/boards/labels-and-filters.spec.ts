/**
 * A board's labels, and the filters above its lists. Labels belong to the board, so making,
 * changing or deleting one in the task dialog's picker changes it on every card that carries it.
 * The label and assignee filters narrow the board to the matching cards without changing what is
 * stored, and without changing how full each list counts as.
 */
import { queryDocuments, readDocument } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import { expectSuspectedBug, getDialog } from "../fixtures/util";
import { listColumn, taskCard, updateTask } from "./board-page";

type StoredLabel = { readonly name: string; readonly color: string; readonly emoji: string | null };

test.describe("Labels", () => {
  test("creates, edits and deletes a board's labels from a task's label picker", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [
        { title: "To Do", tasks: [{ title: "Crash on save" }, { title: "Polish the icons" }] },
      ],
      labels: [{ name: "Bug", color: "#EF4444", emoji: "🐛" }],
    });
    const [crash, polish] = board.lists[0]!.tasks;
    const bug = board.labels[0]!;
    await updateTask(request, board.boardId, crash!.id, { labelIds: [bug.id] });
    await updateTask(request, board.boardId, polish!.id, { labelIds: [bug.id] });
    await page.goto(`/board/${board.boardId}`);
    await expect(taskCard(page, "Crash on save")).toContainText("Bug");

    await taskCard(page, "Crash on save").click();
    const taskDialog = getDialog(page).filter({ has: page.getByRole("tab", { name: "Details" }) });
    await taskDialog.getByRole("button", { name: "Edit labels" }).click();

    // Create a label.
    await taskDialog.getByRole("button", { name: "Create label" }).click();
    const createDialog = getDialog(page).filter({
      has: page.getByRole("heading", { name: "Create Label" }),
    });
    await createDialog.getByRole("textbox", { name: "Name" }).fill("Customer");
    await createDialog.getByRole("radio", { name: "#22C55E" }).click();
    await expect(createDialog.getByRole("radio", { name: "#22C55E" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await createDialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(createDialog).toHaveCount(0);

    await expect(taskDialog.getByRole("checkbox", { name: "Toggle label Customer" })).toBeVisible();
    await expect
      .poll(async () => {
        const labels = await queryDocuments<StoredLabel>(request, "labels", [], {
          parent: `boards/${board.boardId}`,
        });
        return labels.map(({ data }) => ({ name: data.name, color: data.color }));
      })
      .toEqual(
        expect.arrayContaining([
          { name: "Bug", color: "#EF4444" },
          { name: "Customer", color: "#22C55E" },
        ]),
      );

    // Rename a label, and every card carrying it follows.
    await labelRow(taskDialog, "Bug")
      .getByRole("button", { name: "Edit label", exact: true })
      .click();
    const editDialog = getDialog(page).filter({
      has: page.getByRole("heading", { name: "Edit Label" }),
    });
    const name = editDialog.getByRole("textbox", { name: "Name" });
    await expect(name).toHaveValue("Bug");
    await name.fill("Defect");
    await editDialog.getByRole("button", { name: "Save" }).click();
    await expect(editDialog).toHaveCount(0);
    await expect(taskDialog.getByRole("checkbox", { name: "Toggle label Defect" })).toBeVisible();
    await expect
      .poll(
        async () =>
          (await readDocument<StoredLabel>(request, `boards/${board.boardId}/labels/${bug.id}`))
            ?.name,
      )
      .toBe("Defect");

    await page.keyboard.press("Escape");
    await expect(taskDialog).toHaveCount(0);
    await expect(taskCard(page, "Polish the icons")).toContainText("Defect");
    await expect(taskCard(page, "Crash on save")).toContainText("Defect");

    // Delete a label, and it comes off every card that carried it.
    await taskCard(page, "Crash on save").click();
    await taskDialog.getByRole("button", { name: "Edit labels" }).click();
    await labelRow(taskDialog, "Defect").getByRole("button", { name: "Delete label" }).click();
    await expect(taskDialog.getByRole("checkbox", { name: "Toggle label Defect" })).toHaveCount(0);
    await expect
      .poll(() => readDocument(request, `boards/${board.boardId}/labels/${bug.id}`))
      .toBeUndefined();
    await expect
      .poll(async () => {
        const tasks = await queryDocuments<{ labelIds: string[] }>(request, "tasks", [], {
          parent: `boards/${board.boardId}`,
        });
        return tasks.map(({ data }) => data.labelIds);
      })
      .toEqual([[], []]);

    await page.keyboard.press("Escape");
    await expect(taskCard(page, "Polish the icons")).not.toContainText("Defect");
    await expect(taskCard(page, "Crash on save")).not.toContainText("Defect");
  });

  test("renames a label that has no emoji", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Crash on save" }] }],
    });
    await page.goto(`/board/${board.boardId}`);
    await taskCard(page, "Crash on save").click();
    const taskDialog = getDialog(page).filter({ has: page.getByRole("tab", { name: "Details" }) });
    await taskDialog.getByRole("button", { name: "Edit labels" }).click();

    // A label made in the app without an emoji, as most hand-made labels are.
    await taskDialog.getByRole("button", { name: "Create label" }).click();
    const createDialog = getDialog(page).filter({
      has: page.getByRole("heading", { name: "Create Label" }),
    });
    await createDialog.getByRole("textbox", { name: "Name" }).fill("Plain");
    await createDialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(createDialog).toHaveCount(0);
    const [created] = await queryDocuments<StoredLabel>(request, "labels", [], {
      parent: `boards/${board.boardId}`,
    });
    expect(created?.data).toMatchObject({ name: "Plain", emoji: null });

    await labelRow(taskDialog, "Plain")
      .getByRole("button", { name: "Edit label", exact: true })
      .click();
    const editDialog = getDialog(page).filter({
      has: page.getByRole("heading", { name: "Edit Label" }),
    });
    await expect(editDialog.getByRole("textbox", { name: "Name" })).toHaveValue("Plain");
    await editDialog.getByRole("textbox", { name: "Name" }).fill("Plainer");

    expectSuspectedBug(
      "Saving a label with no emoji writes `emoji: undefined`, which Firestore refuses, so the " +
        "edit dialog shows 'Something went wrong' and the label keeps its old name",
    );
    await editDialog.getByRole("button", { name: "Save" }).click();
    // Wait for whichever way the save goes, then check which it was, so a failed save fails here
    // at once rather than by outlasting a wait.
    const failed = editDialog.getByText("Something went wrong. Please try again.");
    const renamed = taskDialog.getByRole("checkbox", { name: "Toggle label Plainer" });
    await expect(failed.or(renamed)).toBeVisible();
    expect(await failed.isVisible(), "the edit dialog reports the save failed").toBe(false);
    await expect(editDialog).toHaveCount(0);
    await expect(renamed).toBeVisible();
    await expect
      .poll(async () => (await readDocument<StoredLabel>(request, created!.path))?.name)
      .toBe("Plainer");
  });
});

test.describe("Board filters", () => {
  test("filters the board by label, without changing how full each list is", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [
        { title: "To Do", tasks: [{ title: "Crash on save" }, { title: "Dark mode" }] },
        { title: "Done", tasks: [{ title: "Slow search" }, { title: "Tidy the docs" }] },
      ],
      labels: [
        { name: "Bug", color: "#EF4444" },
        { name: "Feature", color: "#3B82F6" },
      ],
    });
    const [bug, feature] = board.labels;
    const [crash, darkMode] = board.lists[0]!.tasks;
    const [slowSearch] = board.lists[1]!.tasks;
    await updateTask(request, board.boardId, crash!.id, { labelIds: [bug!.id] });
    await updateTask(request, board.boardId, slowSearch!.id, { labelIds: [bug!.id] });
    await updateTask(request, board.boardId, darkMode!.id, { labelIds: [feature!.id] });
    await page.goto(`/board/${board.boardId}`);
    await expect(taskCard(page, "Tidy the docs")).toBeVisible();

    const labelFilter = page.locator("app-label-filter").getByRole("combobox");
    await labelFilter.click();
    await page.getByRole("option", { name: "Bug", exact: true }).click();
    await page.keyboard.press("Escape");

    await expect(taskCard(page, "Crash on save")).toBeVisible();
    await expect(taskCard(page, "Slow search")).toBeVisible();
    await expect(taskCard(page, "Dark mode")).toHaveCount(0);
    await expect(taskCard(page, "Tidy the docs")).toHaveCount(0);
    await expect(labelFilter).toContainText("Bug");
    // A hidden card still takes up its place in its list.
    await expect(listColumn(page, "To Do").getByLabel("2 of 20 tasks")).toBeVisible();

    // A second label widens the filter to cards carrying either.
    await labelFilter.click();
    await page.getByRole("option", { name: "Feature", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(taskCard(page, "Dark mode")).toBeVisible();
    await expect(taskCard(page, "Crash on save")).toBeVisible();
    await expect(taskCard(page, "Tidy the docs")).toHaveCount(0);

    // Clearing both shows the whole board again.
    await labelFilter.click();
    await page.getByRole("option", { name: "Bug", exact: true }).click();
    await page.getByRole("option", { name: "Feature", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(taskCard(page, "Tidy the docs")).toBeVisible();
    await expect(taskCard(page, "Dark mode")).toBeVisible();
    await expect(taskCard(page, "Slow search")).toBeVisible();
  });

  test("filters the board by assignee", async ({
    authenticatedPage: page,
    request,
    testUser,
    teammate,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [
        {
          title: "To Do",
          tasks: [
            { title: "Mine", assignedTo: [testUser.uid] },
            { title: "Theirs", assignedTo: [teammate.uid] },
            { title: "Shared", assignedTo: [testUser.uid, teammate.uid] },
            { title: "Nobody's" },
          ],
        },
      ],
      collaborators: [teammate.uid],
    });
    await page.goto(`/board/${board.boardId}`);
    await expect(taskCard(page, "Nobody's")).toBeVisible();

    const assigneeFilter = page.locator("app-assignee-filter").getByRole("combobox");
    await assigneeFilter.click();
    // Everyone on the board can be filtered by: its owner and the people it is shared with.
    await expect(page.getByRole("option", { name: testUser.name })).toBeVisible();
    await page.getByRole("option", { name: teammate.name }).click();
    await page.keyboard.press("Escape");

    await expect(taskCard(page, "Theirs")).toBeVisible();
    await expect(taskCard(page, "Shared")).toBeVisible();
    await expect(taskCard(page, "Mine")).toHaveCount(0);
    await expect(taskCard(page, "Nobody's")).toHaveCount(0);
    await expect(assigneeFilter).toContainText(teammate.name);

    await assigneeFilter.click();
    await page.getByRole("option", { name: testUser.name }).click();
    await page.keyboard.press("Escape");
    await expect(taskCard(page, "Mine")).toBeVisible();
    await expect(taskCard(page, "Theirs")).toBeVisible();
    await expect(taskCard(page, "Nobody's")).toHaveCount(0);
    await expect(assigneeFilter).toContainText("+1 more");

    // A filter is a view, not a change: a reload shows the whole board.
    await page.reload();
    await expect(taskCard(page, "Nobody's")).toBeVisible();
    await expect(taskCard(page, "Mine")).toBeVisible();
  });
});

/**
 * A label's row in the task dialog's label picker, with its edit and delete buttons.
 */
function labelRow(scope: ReturnType<typeof getDialog>, name: string) {
  return scope
    .locator("div")
    .filter({ has: scope.page().getByRole("checkbox", { name: `Toggle label ${name}` }) })
    .last();
}
