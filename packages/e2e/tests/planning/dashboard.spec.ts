/**
 * The dashboard, the first page after signing in: a summary across every board the person owns or
 * has been given, live. It counts the tickets assigned to them and the urgent ones (overdue, or due
 * within three days), breaks every ticket down by list, lists the urgent tickets for the whole team
 * or the person alone, and shows the latest tickets created anywhere.
 */
import { type Locator, type Page } from "@playwright/test";

import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import { uniqueName } from "../fixtures/util";
import { DAY_MS } from "./dates";

const HOUR_MS = 3_600_000;

/**
 * One of the metric cards at the top of the dashboard, by its label.
 */
function metric(page: Page, label: string): Locator {
  return page.locator("app-metric-card").filter({ hasText: label });
}

/**
 * The row of the status breakdown for a list title.
 */
function statusRow(page: Page, title: string): Locator {
  return page
    .locator("app-status-breakdown")
    .getByText(title, { exact: true })
    .locator("xpath=../..");
}

test.describe("Dashboard", () => {
  test("sums up the tickets across every board the person is on", async ({
    authenticatedPage: page,
    request,
    testUser,
    teammate,
  }) => {
    const now = Date.now();
    const website = await seedBoard(request, testUser.uid, {
      title: uniqueName("Website"),
      lists: [
        {
          title: "To Do",
          tasks: [
            {
              title: "Fix the checkout bug",
              assignedTo: [testUser.uid],
              dueDate: new Date(now - 3.5 * DAY_MS),
              createdAt: new Date(now - 3 * HOUR_MS),
            },
            {
              title: "Write the changelog",
              assignedTo: [teammate.uid],
              dueDate: new Date(now + 1.5 * DAY_MS),
              createdAt: new Date(now - 4 * HOUR_MS),
            },
            {
              // Archived tickets are done with, and left out of every count.
              title: "Old archived ticket",
              assignedTo: [testUser.uid],
              dueDate: new Date(now - DAY_MS * 2),
              archive: true,
              archivedAt: new Date(now - DAY_MS),
            },
          ],
        },
        {
          title: "In Progress",
          tasks: [
            {
              title: "Redesign the pricing page",
              assignedTo: [testUser.uid],
              dueDate: new Date(now + 10 * DAY_MS),
              createdAt: new Date(now - 5 * HOUR_MS),
            },
          ],
        },
        {
          title: "Done",
          tasks: [
            {
              title: "Set up analytics",
              assignedTo: [testUser.uid, teammate.uid],
              createdAt: new Date(now - 6 * HOUR_MS),
            },
          ],
        },
      ],
    });
    const mobile = await seedBoard(request, teammate.uid, {
      title: uniqueName("Mobile"),
      collaborators: [testUser.uid],
      lists: [
        {
          title: "To Do",
          tasks: [
            {
              title: "Ship the iOS beta",
              assignedTo: [testUser.uid],
              dueDate: new Date(now + 2.5 * DAY_MS),
              createdAt: new Date(now - 2 * HOUR_MS),
            },
          ],
        },
        { title: "Done" },
      ],
    });

    await page.goto("/");

    await expect(page.getByRole("heading", { level: 1, name: "Test" })).toBeVisible();
    await expect(page.getByText("Here's what's happening across 2 boards.")).toBeVisible();

    // The person's own tickets: four live ones, two of them urgent.
    await expect(metric(page, "Total tickets").getByText("4", { exact: true })).toBeVisible();
    await expect(metric(page, "Urgent").getByText("2", { exact: true })).toBeVisible();

    // Every ticket by its list's title, across both boards, with the person's share.
    await expect(statusRow(page, "To Do").getByLabel("2 of 3 assigned to you")).toBeVisible();
    await expect(statusRow(page, "In Progress").getByLabel("1 of 1 assigned to you")).toBeVisible();
    await expect(statusRow(page, "Done").getByLabel("1 of 1 assigned to you")).toBeVisible();
    // The busiest list leads; lists with as many tickets as each other come in no set order.
    await expect(
      page
        .locator("app-status-breakdown")
        .getByText(/^(To Do|In Progress|Done)$/)
        .first(),
    ).toHaveText("To Do");

    // The team's urgent tickets, the most pressing first.
    const urgent = page.locator("app-urgent-tickets").getByRole("listitem");
    await expect(urgent).toHaveCount(3);
    await expect(urgent.nth(0)).toContainText("Fix the checkout bug");
    await expect(urgent.nth(0)).toContainText(website.title);
    await expect(urgent.nth(0)).toContainText("3d overdue");
    await expect(urgent.nth(1)).toContainText("Write the changelog");
    await expect(urgent.nth(1)).toContainText("Due tomorrow");
    await expect(urgent.nth(2)).toContainText("Ship the iOS beta");
    await expect(urgent.nth(2)).toContainText(mobile.title);
    await expect(urgent.nth(2)).toContainText("Due in 3d");

    // Only the person's own.
    await page.getByRole("button", { name: "Only my urgent tickets" }).click();
    await expect(urgent).toHaveCount(2);
    await expect(urgent.nth(0)).toContainText("Fix the checkout bug");
    await expect(urgent.nth(1)).toContainText("Ship the iOS beta");

    // Every new ticket, the newest first, each credited to whoever created it.
    const activity = page.locator("app-activity-timeline").getByRole("listitem");
    await expect(activity).toHaveCount(5);
    await expect(activity.nth(0)).toContainText(`${teammate.name} created Ship the iOS beta`);
    await expect(activity.nth(0)).toContainText(mobile.title);
    await expect(activity.nth(0)).toContainText("2h ago");
    await expect(activity.nth(1)).toContainText(`${testUser.name} created Fix the checkout bug`);
    await expect(activity.nth(2)).toContainText(`${testUser.name} created Write the changelog`);
    await expect(activity.nth(4)).toContainText(`${testUser.name} created Set up analytics`);
    await expect(activity.nth(4)).toContainText("Done");
  });

  test("counts a board's tickets the moment it is shared", async ({
    authenticatedPage: page,
    request,
    testUser,
    teammate,
  }) => {
    await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Book flights", assignedTo: [testUser.uid] }] }],
    });

    await page.goto("/");
    await expect(page.getByText("Here's what's happening across 1 board.")).toBeVisible();
    await expect(metric(page, "Total tickets").getByText("1", { exact: true })).toBeVisible();

    await seedBoard(request, teammate.uid, {
      collaborators: [testUser.uid],
      lists: [
        {
          title: "To Do",
          tasks: [
            {
              title: "Pack the demo kit",
              assignedTo: [testUser.uid],
              dueDate: new Date(Date.now() + 0.5 * DAY_MS),
            },
          ],
        },
      ],
    });

    await expect(page.getByText("Here's what's happening across 2 boards.")).toBeVisible();
    await expect(metric(page, "Total tickets").getByText("2", { exact: true })).toBeVisible();
    await expect(metric(page, "Urgent").getByText("1", { exact: true })).toBeVisible();
    await expect(page.locator("app-urgent-tickets")).toContainText("Pack the demo kit");
    await expect(page.locator("app-urgent-tickets")).toContainText("Due today");
  });

  test("says there's nothing yet to someone with no boards", async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/");

    await expect(page.getByText("Here's what's happening across 0 boards.")).toBeVisible();
    await expect(metric(page, "Total tickets").getByText("0", { exact: true })).toBeVisible();
    await expect(metric(page, "Urgent").getByText("0", { exact: true })).toBeVisible();
    await expect(page.getByText("No tickets on any of your boards yet.")).toBeVisible();
    await expect(page.getByText("Nothing urgent right now")).toBeVisible();
    await expect(page.getByText("The team is on top of things.")).toBeVisible();
    await page.getByRole("button", { name: "Only my urgent tickets" }).click();
    await expect(page.getByText("You're all clear. Take a breath.")).toBeVisible();
    await expect(
      page.getByText("No activity yet — create a ticket to get things moving."),
    ).toBeVisible();
  });
});
