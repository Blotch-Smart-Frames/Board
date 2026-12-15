/**
 * Planning a board in sprints, from any task's Sprint tab: setting how long a sprint runs, creating
 * sprints that follow one another, renaming and removing them, and giving a task a sprint's dates.
 */
import { type Board, type Sprint, type Task } from "@blotch/model";
import { type Locator, type Page } from "@playwright/test";

import { listDocumentIds, queryDocuments, readDocument } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import { getDialog } from "../fixtures/util";
import { taskCard } from "../collaboration/board-page";
import { endOfDayFromToday, longDate, startOfDayFromToday } from "./dates";
import { seedSprints } from "./seed-sprint";

/**
 * Opens a task's Sprint tab, and resolves to the task's dialog.
 */
async function openSprintTab(page: Page, title: string): Promise<Locator> {
  await taskCard(page, title).click();
  const detail = getDialog(page).filter({ has: page.getByRole("tablist") });
  await detail.getByRole("tab", { name: "Sprint" }).click();
  return detail;
}

/**
 * The sprint dialog, open over the task's.
 */
function sprintDialog(page: Page, heading: "Create Sprint" | "Edit Sprint"): Locator {
  return getDialog(page).filter({ has: page.getByRole("heading", { name: heading }) });
}

test.describe("Sprints", () => {
  test("plans sprints back to back, each as long as the board's sprints run", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Write the onboarding guide" }] }],
    });
    await page.goto(`/board/${board.boardId}`);
    const detail = await openSprintTab(page, "Write the onboarding guide");
    await expect(detail.getByText("No sprints created yet")).toBeVisible();

    // A week rather than the usual two.
    await detail.getByRole("button", { name: "Create Sprint" }).click();
    let dialog = sprintDialog(page, "Create Sprint");
    await expect(dialog.getByLabel("Default sprint duration")).toHaveValue("14");
    await dialog.getByLabel("Default sprint duration").fill("7");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect
      .poll(
        async () => (await readDocument<Board>(request, `boards/${board.boardId}`))?.sprintConfig,
      )
      .toEqual({ durationDays: 7 });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);

    // The first sprint starts today.
    await detail.getByRole("button", { name: "Create Sprint" }).click();
    dialog = sprintDialog(page, "Create Sprint");
    await expect(dialog.getByRole("textbox", { name: "Sprint Name" })).toHaveValue("Sprint 1");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(detail.getByText("Sprint 1", { exact: true })).toBeVisible();
    await expect(
      detail.getByText(`${longDate(startOfDayFromToday(0))} - ${longDate(endOfDayFromToday(6))}`),
    ).toBeVisible();

    // The next starts the day after it ends.
    await detail.getByRole("button", { name: "Create Sprint" }).click();
    dialog = sprintDialog(page, "Create Sprint");
    await expect(dialog.getByRole("textbox", { name: "Sprint Name" })).toHaveValue("Sprint 2");
    await dialog.getByRole("textbox", { name: "Sprint Name" }).fill("Launch week");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(detail.getByText("Launch week", { exact: true })).toBeVisible();
    await expect(
      detail.getByText(`${longDate(startOfDayFromToday(7))} - ${longDate(endOfDayFromToday(13))}`),
    ).toBeVisible();

    const sprints = await queryDocuments<Sprint>(
      request,
      "sprints",
      [{ fieldPath: "name", op: "IN", value: ["Sprint 1", "Launch week"] }],
      { parent: `boards/${board.boardId}` },
    );
    const byName = new Map(sprints.map(({ data }) => [data.name, data]));
    expect(byName.get("Sprint 1")).toMatchObject({
      startDate: startOfDayFromToday(0),
      endDate: endOfDayFromToday(6),
    });
    expect(byName.get("Launch week")).toMatchObject({
      startDate: startOfDayFromToday(7),
      endDate: endOfDayFromToday(13),
    });
  });

  test("gives a task a sprint's dates", async ({ authenticatedPage: page, request, testUser }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Migrate the billing tables" }] }],
    });
    const taskId = board.lists[0]?.tasks[0]?.id;
    await seedSprints(request, board.boardId, [
      { name: "Data sprint", startDate: startOfDayFromToday(2), endDate: endOfDayFromToday(15) },
    ]);

    await page.goto(`/board/${board.boardId}`);
    const detail = await openSprintTab(page, "Migrate the billing tables");
    await detail.getByText("Data sprint", { exact: true }).click();

    // The task runs the whole sprint, to the end of its last day.
    await expect
      .poll(() => readDocument<Task>(request, `boards/${board.boardId}/tasks/${taskId}`))
      .toMatchObject({ startDate: startOfDayFromToday(2), dueDate: endOfDayFromToday(15) });
  });

  test("renames a sprint, and removes it", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Tidy the backlog" }] }],
    });
    const [sprintId] = await seedSprints(request, board.boardId, [
      { name: "Sprint 1", startDate: startOfDayFromToday(0), endDate: endOfDayFromToday(13) },
    ]);
    const sprintPath = `boards/${board.boardId}/sprints/${sprintId}`;

    await page.goto(`/board/${board.boardId}`);
    const detail = await openSprintTab(page, "Tidy the backlog");
    await expect(detail.getByText("Sprint 1", { exact: true })).toBeVisible();

    await detail.getByRole("button", { name: "Edit sprint" }).click();
    const dialog = sprintDialog(page, "Edit Sprint");
    // Editing a sprint leaves the board's sprint length alone.
    await expect(dialog.getByLabel("Default sprint duration")).toHaveCount(0);
    const name = dialog.getByRole("textbox", { name: "Sprint Name" });
    await expect(name).toHaveValue("Sprint 1");
    await name.fill("");
    await expect(dialog.getByText("Name is required")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await name.fill("Hardening sprint");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);

    await expect(detail.getByText("Hardening sprint", { exact: true })).toBeVisible();
    await expect
      .poll(async () => (await readDocument<Sprint>(request, sprintPath))?.name)
      .toBe("Hardening sprint");

    await detail.getByRole("button", { name: "Delete sprint" }).click();
    await expect(detail.getByText("No sprints created yet")).toBeVisible();
    await expect
      .poll(() => listDocumentIds(request, `boards/${board.boardId}/sprints`))
      .toEqual([]);
  });
});
