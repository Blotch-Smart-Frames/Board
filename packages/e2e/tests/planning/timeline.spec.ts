/**
 * The board's timeline: every task with a start and a due date as a bar in its list's row, which
 * can be dragged to new dates or another list, or stretched to a new due date, with the board's
 * sprints drawn behind. The timeline lays days out at a fixed width, so a drag of so many pixels
 * is a move of so many days.
 */
import { type Task } from "@blotch/model";
import { type Locator, type Page } from "@playwright/test";

import { readDocument } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import { expectSuspectedBug, getDialog } from "../fixtures/util";
import { listColumn, taskCard, waitForBoard } from "../collaboration/board-page";
import { DAY_MS, shortDate, startOfDayFromToday } from "./dates";
import { seedSprints } from "./seed-sprint";

/**
 * How wide the timeline draws a day.
 */
const DAY_WIDTH_PX = 120;

/**
 * Opens a board and switches it to its timeline.
 */
async function openTimeline(page: Page, boardId: string): Promise<void> {
  await page.goto(`/board/${boardId}`);
  await waitForBoard(page);
  await page.getByRole("button", { name: "Timeline view" }).click();
  await expect(page.getByRole("button", { name: "Timeline view" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
}

/**
 * A task's bar on the timeline.
 */
function bar(scope: Page | Locator, title: string): Locator {
  return scope.getByRole("button", { name: `View task ${title}`, exact: true });
}

/**
 * A list's row on the timeline.
 */
function row(page: Page, listId: string | undefined): Locator {
  return page.locator(`app-timeline-row[data-row-id="${listId}"]`);
}

/**
 * A day's label in the timeline's header, such as "Tue, Mar 4".
 */
function dayLabel(date: Date): string {
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short" }).format(date);
  return `${weekday}, ${shortDate(date)}`;
}

/**
 * A task that runs from today to tomorrow, so its bar is on screen when the timeline opens.
 */
function scheduledToday(title: string): { title: string; startDate: Date; dueDate: Date } {
  return { title, startDate: startOfDayFromToday(0), dueDate: startOfDayFromToday(1) };
}

/**
 * Rests the pointer over the timeline, where a scroll wheel scrolls it.
 */
async function pointAtTimeline(page: Page): Promise<void> {
  const box = await page.locator("app-timeline-grid").boundingBox();
  if (!box) throw new Error("The timeline is not on screen");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

/**
 * Presses on `target` at `x` along its width, moves the pointer by `dx` and `dy` in small steps as a
 * hand would, and lets go.
 */
async function drag(
  page: Page,
  target: Locator,
  { x, dx, dy = 0 }: { readonly x: "middle" | "end"; readonly dx: number; readonly dy?: number },
): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error("The bar to drag is not on screen");
  const startX = x === "middle" ? box.x + box.width / 2 : box.x + box.width - 3;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 10 });
  await page.mouse.up();
}

test.describe("Timeline", () => {
  test("draws each scheduled task as a bar in its list's row, and counts the rest", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const reviewStart = startOfDayFromToday(1);
    const board = await seedBoard(request, testUser.uid, {
      lists: [
        {
          title: "To Do",
          tasks: [
            {
              title: "Design review",
              startDate: reviewStart,
              dueDate: new Date(reviewStart.getTime() + 2 * DAY_MS),
            },
            { title: "Someday idea" },
          ],
        },
        {
          title: "Done",
          tasks: [
            {
              title: "Kickoff",
              startDate: startOfDayFromToday(-2),
              dueDate: startOfDayFromToday(-1),
            },
          ],
        },
      ],
    });
    const [toDo, done] = board.lists;

    await openTimeline(page, board.boardId);

    await expect(page.getByText("Lists", { exact: true })).toBeVisible();
    await expect(bar(row(page, toDo?.id), "Design review")).toBeVisible();
    await expect(bar(row(page, done?.id), "Kickoff")).toBeVisible();
    await expect(bar(page, "Someday idea")).toHaveCount(0);
    await expect(page.getByText("1 task hidden.")).toBeVisible();
    await expect(page.getByText("Tasks need both start and due dates to appear")).toBeVisible();

    // A bar is as long as its task runs: two days here.
    const box = await bar(page, "Design review").boundingBox();
    expect(box?.width).toBeCloseTo(2 * DAY_WIDTH_PX, 0);
    // The header counts the days from a few before today.
    await expect(page.getByText(dayLabel(startOfDayFromToday(0)), { exact: true })).toBeVisible();
  });

  test("opens a task from its bar with the keyboard", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [scheduledToday("Plan the launch")] }],
    });

    await openTimeline(page, board.boardId);
    await bar(page, "Plan the launch").focus();
    await page.keyboard.press("Enter");

    const detail = getDialog(page);
    await expect(detail.getByRole("heading", { name: "Plan the launch" })).toBeVisible();
    await detail.getByRole("tab", { name: "Sprint" }).click();
    await expect(detail.getByRole("tab", { name: "Sprint" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  // Suspected bug: clicking a bar can open its task and close it again at once. The bar opens its
  // task as the press ends, and the click that follows the same press can land on the dialog's
  // backdrop, which closes it. Whether it does depends on whether the dialog is drawn before the
  // click arrives, so it fails only some of the time (every time in a quiet browser, but not
  // always under load), and is left out of the run until the race is gone. Opening a task from
  // its bar with the keyboard is covered above.
  test.fixme("opens a task from its bar with a click, and keeps it open", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [scheduledToday("Plan the launch")] }],
    });

    await openTimeline(page, board.boardId);
    await expect(bar(page, "Plan the launch")).toBeVisible();

    await bar(page, "Plan the launch").click();
    const detail = getDialog(page);
    await expect(detail.getByRole("heading", { name: "Plan the launch" })).toBeVisible();
    await detail.getByRole("tab", { name: "Sprint" }).click({ timeout: 5_000 });
    await expect(detail.getByRole("tab", { name: "Sprint" })).toHaveAttribute(
      "aria-selected",
      "true",
      { timeout: 5_000 },
    );
  });

  test("moves a task's dates by dragging its bar along", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const start = startOfDayFromToday(1);
    const due = startOfDayFromToday(3);
    const board = await seedBoard(request, testUser.uid, {
      lists: [
        { title: "To Do", tasks: [{ title: "Write the brief", startDate: start, dueDate: due }] },
      ],
    });
    const taskPath = `boards/${board.boardId}/tasks/${board.lists[0]?.tasks[0]?.id}`;

    await openTimeline(page, board.boardId);
    // Two days earlier, so the pointer stays on the page from start to finish.
    await drag(page, bar(page, "Write the brief"), { x: "middle", dx: -2 * DAY_WIDTH_PX });

    await expect
      .poll(() => readDocument<Task>(request, taskPath))
      .toMatchObject({
        startDate: new Date(start.getTime() - 2 * DAY_MS),
        dueDate: new Date(due.getTime() - 2 * DAY_MS),
      });
    // A drag is not a click: the task stays closed.
    await expect(getDialog(page)).toHaveCount(0);
  });

  test("moves a task's due date by stretching the end of its bar", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const start = startOfDayFromToday(1);
    const due = startOfDayFromToday(2);
    const board = await seedBoard(request, testUser.uid, {
      lists: [
        { title: "To Do", tasks: [{ title: "Edit the video", startDate: start, dueDate: due }] },
      ],
    });
    const taskPath = `boards/${board.boardId}/tasks/${board.lists[0]?.tasks[0]?.id}`;

    await openTimeline(page, board.boardId);
    await drag(page, bar(page, "Edit the video"), { x: "end", dx: DAY_WIDTH_PX });

    await expect
      .poll(() => readDocument<Task>(request, taskPath))
      .toMatchObject({ startDate: start, dueDate: new Date(due.getTime() + DAY_MS) });
    await expect
      .poll(async () => (await bar(page, "Edit the video").boundingBox())?.width)
      .toBeCloseTo(2 * DAY_WIDTH_PX, 0);
  });

  test("moves a task to another list by dragging its bar into that list's row", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const start = startOfDayFromToday(1);
    const due = startOfDayFromToday(2);
    const board = await seedBoard(request, testUser.uid, {
      lists: [
        { title: "To Do", tasks: [{ title: "Record the demo", startDate: start, dueDate: due }] },
        { title: "In Progress" },
      ],
    });
    const [toDo, inProgress] = board.lists;
    const taskPath = `boards/${board.boardId}/tasks/${toDo?.tasks[0]?.id}`;

    await openTimeline(page, board.boardId);
    const from = await row(page, toDo?.id).boundingBox();
    const to = await row(page, inProgress?.id).boundingBox();
    if (!from || !to) throw new Error("The timeline's rows are not on screen");
    await drag(page, bar(page, "Record the demo"), { x: "middle", dx: 0, dy: to.y - from.y });

    await expect(bar(row(page, inProgress?.id), "Record the demo")).toBeVisible();
    await expect
      .poll(() => readDocument<Task>(request, taskPath))
      .toMatchObject({ listId: inProgress?.id, startDate: start, dueDate: due });

    await page.getByRole("button", { name: "Kanban view" }).click();
    await expect(taskCard(listColumn(page, "In Progress"), "Record the demo")).toBeVisible();
  });

  test("draws the board's sprints behind the tasks", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [
        {
          title: "To Do",
          tasks: [
            {
              title: "Polish the onboarding",
              startDate: startOfDayFromToday(0),
              dueDate: startOfDayFromToday(1),
            },
          ],
        },
      ],
    });
    const sprintStart = startOfDayFromToday(-1);
    const sprintEnd = startOfDayFromToday(5);
    await seedSprints(request, board.boardId, [
      { name: "Polish sprint", startDate: sprintStart, endDate: sprintEnd },
    ]);

    await openTimeline(page, board.boardId);

    await expect(page.getByText("Polish sprint", { exact: true })).toBeVisible();
    await expect(
      page.getByText(`${shortDate(sprintStart)} - ${shortDate(sprintEnd)}`, { exact: true }),
    ).toBeVisible();
  });

  test("adds later days as it is scrolled towards the end", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [scheduledToday("Q3 planning")] }],
    });
    // Further ahead than the timeline first reaches.
    const later = dayLabel(startOfDayFromToday(21));

    await openTimeline(page, board.boardId);
    await expect(page.getByText(later, { exact: true })).toHaveCount(0);
    await pointAtTimeline(page);
    await expect
      .poll(
        async () => {
          await page.mouse.wheel(DAY_WIDTH_PX * 4, 0);
          return page.getByText(later, { exact: true }).count();
        },
        { intervals: [200] },
      )
      .toBe(1);
    await expect(page.getByText(later, { exact: true })).toBeVisible();
  });

  test("adds earlier days as it is scrolled back from where it opens", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [scheduledToday("Retro follow-ups")] }],
    });
    // Further back than the timeline first reaches.
    const earlier = dayLabel(startOfDayFromToday(-8));

    await openTimeline(page, board.boardId);
    await expect(bar(page, "Retro follow-ups")).toBeVisible();
    await expect(page.getByText(dayLabel(startOfDayFromToday(-3)), { exact: true })).toBeVisible();
    await expect(page.getByText(earlier, { exact: true })).toHaveCount(0);

    expectSuspectedBug(
      "the timeline opens scrolled to its first day, and it only adds earlier days on a scroll " +
        "that ends short of that edge, so scrolling back from where it opens never reaches them",
    );
    await pointAtTimeline(page);
    for (let turn = 0; turn < 5; turn++) {
      await page.mouse.wheel(-DAY_WIDTH_PX * 2, 0);
    }
    await expect(page.getByText(earlier, { exact: true })).toBeVisible({ timeout: 3_000 });
  });

  test("says what it needs when there is nothing to draw", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const noLists = await seedBoard(request, testUser.uid, { lists: [] });
    const noTasks = await seedBoard(request, testUser.uid, { lists: [{ title: "To Do" }] });
    const unscheduled = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Whenever" }, { title: "Some time" }] }],
    });

    await page.goto(`/board/${noLists.boardId}`);
    await page.getByRole("button", { name: "Timeline view" }).click();
    await expect(
      page.getByText("No lists in this board. Add a list to start using the timeline."),
    ).toBeVisible();

    await openTimeline(page, noTasks.boardId);
    await expect(page.getByText("No tasks in this board yet.")).toBeVisible();

    await openTimeline(page, unscheduled.boardId);
    await expect(page.getByText("2 tasks hidden.")).toBeVisible();
    await expect(
      page.getByText("Set start and due dates on tasks to see them in the timeline."),
    ).toBeVisible();
  });
});
