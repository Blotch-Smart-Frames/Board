/**
 * When a task happens, set from the Sprint tab of its detail dialog: a start and due date picked
 * on the calendar, the dates of one of the board's sprints, and whether the task is copied to the
 * person's Google Calendar.
 *
 * Calendar sync needs Google to grant access to the calendar, which the suite cannot: Google's
 * sign-in window is the Auth emulator's, and Google's APIs are out of reach. So it is checked only
 * as far as the app asking for access and leaving sync off, with an explanation, when it is not
 * given.
 *
 * The calendar shows the month of today, so dates are picked from the middle of whatever month
 * it shows, where every day appears once.
 */
import { randomUUID } from "node:crypto";

import { type APIRequestContext, type Locator } from "@playwright/test";

import { seedDocuments } from "../emulator/firestore";
import { seedBoard, type SeededBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import { closeDialog, onlyTask, openTab, openTask, readTask, taskCard } from "./task-dialog";

/**
 * The first day of the month the date picker shows, read from the heading that names its grid.
 */
async function shownMonth(panel: Locator): Promise<Date> {
  const name = await panel
    .getByRole("grid")
    .evaluate(
      (grid) => document.getElementById(grid.getAttribute("aria-labelledby") ?? "")?.textContent,
    );
  const shown = new Date(`1 ${name}`);
  if (Number.isNaN(shown.getTime())) throw new Error(`Unexpected calendar heading: ${name}`);
  return shown;
}

/**
 * How the card shows a due date.
 */
const dueLabel = (date: Date): string =>
  date.toLocaleDateString("en-US", { month: "short", day: "numeric" });

/**
 * Writes a sprint on the board, as its sprint dialog would.
 */
async function seedSprint(
  request: APIRequestContext,
  board: SeededBoard,
  sprint: { readonly name: string; readonly startDate: Date; readonly endDate: Date },
): Promise<void> {
  const now = new Date();
  await seedDocuments(request, {
    [`boards/${board.boardId}/sprints/${randomUUID().replaceAll("-", "")}`]: {
      ...sprint,
      order: "a0",
      createdAt: now,
      updatedAt: now,
    },
  });
}

test.describe("Task dates, sprints and calendar sync", () => {
  test("sets a task's start and due dates on the calendar, and clears them", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Prepare the quarterly report" }] }],
    });
    const task = onlyTask(board);
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    const panel = await openTab(dialog, "Sprint");
    const month = await shownMonth(panel);
    const start = new Date(month.getFullYear(), month.getMonth(), 12);
    const due = new Date(month.getFullYear(), month.getMonth(), 16);

    await panel.getByRole("gridcell", { name: "12", exact: true }).click();
    await panel.getByRole("gridcell", { name: "16", exact: true }).click();

    // Each date is the start of its day where the person is.
    await expect
      .poll(async () => {
        const stored = await readTask(request, board, task.id);
        return [stored?.startDate?.getTime(), stored?.dueDate?.getTime()];
      })
      .toEqual([start.getTime(), due.getTime()]);

    // With a due date, the task can be synced to a calendar.
    await expect(panel.getByRole("switch", { name: "Sync with Google Calendar" })).toBeEnabled();
    await expect(panel.getByText("Set a due date to enable calendar sync")).toHaveCount(0);

    await closeDialog(page);
    await expect(taskCard(page, task.title)).toContainText(dueLabel(due));

    const reopened = await openTask(page, task.title);
    const reopenedPanel = await openTab(reopened, "Sprint");
    await reopenedPanel.getByRole("button", { name: "Clear", exact: true }).click();
    await expect
      .poll(async () => {
        const stored = await readTask(request, board, task.id);
        return [stored?.startDate, stored?.dueDate];
      })
      .toEqual([null, null]);
    await expect(
      reopenedPanel.getByRole("switch", { name: "Sync with Google Calendar" }),
    ).toBeDisabled();
    await expect(reopenedPanel.getByText("Set a due date to enable calendar sync")).toBeVisible();

    await closeDialog(page);
    await expect(taskCard(page, task.title)).not.toContainText(dueLabel(due));
  });

  test("gives a task the dates of one of the board's sprints", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Migrate the database" }] }],
    });
    const task = onlyTask(board);
    const today = new Date();
    const sprint = {
      name: "Sprint Falcon",
      startDate: new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7),
      endDate: new Date(today.getFullYear(), today.getMonth(), today.getDate() + 20),
    };
    await seedSprint(request, board, sprint);
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    const panel = await openTab(dialog, "Sprint");
    const sprintButton = panel.getByRole("button", { name: new RegExp(`^${sprint.name}`) });
    await expect(sprintButton).toBeVisible();
    await expect(panel.getByTestId("sprint-overlap-indicator")).toHaveCount(0);

    await sprintButton.click();

    await expect
      .poll(async () => {
        const stored = await readTask(request, board, task.id);
        return [stored?.startDate?.getTime(), stored?.dueDate?.getTime()];
      })
      .toEqual([sprint.startDate.getTime(), sprint.endDate.getTime()]);
    // The sprint the task now falls in is marked.
    await expect(panel.getByTestId("sprint-overlap-indicator")).toBeVisible();

    await closeDialog(page);
    await expect(taskCard(page, task.title)).toContainText(dueLabel(sprint.endDate));
  });

  test("asks Google for calendar access to sync a task, and leaves sync off when it isn't given", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const due = new Date();
    due.setDate(due.getDate() + 3);
    due.setHours(0, 0, 0, 0);
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Renew the domain", dueDate: due }] }],
    });
    const task = onlyTask(board);
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    const panel = await openTab(dialog, "Sprint");
    const sync = panel.getByRole("switch", { name: "Sync with Google Calendar" });
    await expect(sync).not.toBeChecked();

    // Closing Google's window is a change of mind, and needs no message.
    const firstWindow = page.waitForEvent("popup");
    await sync.click();
    await (await firstWindow).close();
    await expect(sync).not.toBeChecked();
    await expect(sync).toBeEnabled();

    // Choosing the account gives the app a token Google's APIs won't vouch for here, which is
    // how a grant that fails on Google's side looks to the app.
    const secondWindow = page.waitForEvent("popup");
    await sync.click();
    const google = await secondWindow;
    const closed = google.waitForEvent("close");
    await google.getByText(testUser.email, { exact: true }).click();
    await closed;

    await expect(
      page.getByText("Couldn't connect to Google Calendar. Please try again."),
    ).toBeVisible();
    await expect(sync).not.toBeChecked();
    expect((await readTask(request, board, task.id))?.calendarSyncEnabled).toBe(false);
  });
});
