/**
 * Sharing a board: inviting someone by their address from the board's settings, what they and the
 * owner can then do, and taking the board away again. Each person works in a browser of their own,
 * so a change one makes reaches the other only as it would between two machines, through
 * Firestore's live listeners.
 */
import { randomUUID } from "node:crypto";

import { type Board } from "@blotch/model";

import { readDocument } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import { uniqueName } from "../fixtures/util";
import {
  boardLink,
  boardsNav,
  listColumn,
  openBoardOptions,
  openBoardSettings,
  taskCard,
} from "./board-page";

test.describe("Sharing a board", () => {
  test("shares a board by address, and it appears for the teammate without a reload", async ({
    authenticatedPage: page,
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      title: uniqueName("Launch plan"),
      lists: [{ title: "To Do", tasks: [{ title: "Book the venue" }] }],
    });

    const teammatePage = await pageAs(teammate);
    await teammatePage.goto("/board");
    await expect(boardsNav(teammatePage)).toContainText("No boards yet");

    await page.goto(`/board/${board.boardId}`);
    const settings = await openBoardSettings(page);
    // People type addresses however they like; Board keeps them in lower case.
    const typed = teammate.email.toUpperCase();
    await settings.getByRole("textbox", { name: "Invite by email" }).fill(typed);
    await settings.getByRole("button", { name: "Invite" }).click();

    // The teammate works in an organization of their own, so they're from outside this one.
    await expect(
      settings.getByText(`Shared with ${typed}, from outside Test's organization`),
    ).toBeVisible();
    await expect(settings.getByRole("textbox", { name: "Invite by email" })).toHaveValue("");
    await expect(settings.getByText(teammate.email, { exact: true })).toBeVisible();
    await expect(settings.getByRole("button", { name: `Remove ${teammate.name}` })).toBeVisible();
    await expect(
      settings.getByRole("listitem").filter({ hasText: teammate.email }).getByText("External"),
    ).toBeVisible();

    // They find it with the boards shared with them from outside their own organization.
    await expect(
      boardsNav(teammatePage)
        .getByRole("group", { name: "Shared with you" })
        .getByRole("link", { name: board.title, exact: true }),
    ).toBeVisible();
    await boardLink(teammatePage, board.title).click();
    await expect(taskCard(listColumn(teammatePage, "To Do"), "Book the venue")).toBeVisible();

    const stored = await readDocument<Board>(request, `boards/${board.boardId}`);
    expect(stored?.collaborators).toEqual([teammate.uid]);
  });

  test("says so when no one on Board has the address", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid);
    const stranger = `stranger-${randomUUID()}@example.com`;

    await page.goto(`/board/${board.boardId}`);
    const settings = await openBoardSettings(page);
    await settings.getByRole("textbox", { name: "Invite by email" }).fill(stranger);
    await settings.getByRole("button", { name: "Invite" }).click();

    await expect(settings.getByText(`No user found with email: ${stranger}`)).toBeVisible();
    // The address stays, so a typo can be fixed rather than typed again.
    await expect(settings.getByRole("textbox", { name: "Invite by email" })).toHaveValue(stranger);
    const stored = await readDocument<Board>(request, `boards/${board.boardId}`);
    expect(stored?.collaborators).toEqual([]);
  });

  test("won't invite something that isn't an address", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid);

    await page.goto(`/board/${board.boardId}`);
    const settings = await openBoardSettings(page);
    await settings.getByRole("textbox", { name: "Invite by email" }).fill("not an address");

    await expect(settings.getByText("Enter a valid email")).toBeVisible();
    await expect(settings.getByRole("button", { name: "Invite" })).toBeDisabled();
  });

  test("shows everyone who owns the board, and lets no one remove its owner", async ({
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const board = await seedBoard(request, testUser.uid, { collaborators: [teammate.uid] });

    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/board/${board.boardId}`);
    const settings = await openBoardSettings(teammatePage);

    const owner = settings.getByRole("listitem").filter({ hasText: testUser.email });
    await expect(owner).toContainText(testUser.name);
    await expect(owner).toContainText("Owner");
    await expect(owner.getByRole("button")).toHaveCount(0);

    const self = settings.getByRole("listitem").filter({ hasText: teammate.email });
    await expect(self).toContainText(teammate.name);
    await expect(self).not.toContainText("Owner");
    await expect(self.getByRole("button", { name: `Remove ${teammate.name}` })).toBeVisible();
  });

  test("removes a collaborator, who loses the board at once", async ({
    authenticatedPage: page,
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      title: uniqueName("Roadmap"),
      lists: [{ title: "To Do", tasks: [{ title: "Pick the next big bet" }] }],
      collaborators: [teammate.uid],
    });

    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/board/${board.boardId}`);
    await expect(taskCard(teammatePage, "Pick the next big bet")).toBeVisible();

    await page.goto(`/board/${board.boardId}`);
    const settings = await openBoardSettings(page);
    await settings.getByRole("button", { name: `Remove ${teammate.name}` }).click();
    await expect(settings.getByText(teammate.email, { exact: true })).toHaveCount(0);

    await expect(boardLink(teammatePage, board.title)).toHaveCount(0);
    await expect(taskCard(teammatePage, "Pick the next big bet")).toHaveCount(0);

    // The link they kept leads nowhere now.
    await teammatePage.reload();
    await expect(teammatePage.getByText("Board not found")).toBeVisible();
    await expect(taskCard(teammatePage, "Pick the next big bet")).toHaveCount(0);

    const stored = await readDocument<Board>(request, `boards/${board.boardId}`);
    expect(stored?.collaborators).toEqual([]);
  });

  test("lets a collaborator leave a board, but only its owner delete it", async ({
    authenticatedPage: page,
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      title: uniqueName("Offsite"),
      collaborators: [teammate.uid],
    });

    await page.goto(`/board/${board.boardId}`);
    const ownerMenu = await openBoardOptions(page, board.title);
    await expect(ownerMenu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    await expect(ownerMenu.getByRole("menuitem", { name: "Leave board" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    const settings = await openBoardSettings(page);
    await expect(settings.getByText(teammate.email, { exact: true })).toBeVisible();

    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/board/${board.boardId}`);
    const teammateMenu = await openBoardOptions(teammatePage, board.title);
    await expect(teammateMenu.getByRole("menuitem", { name: "Delete" })).toHaveCount(0);
    await teammateMenu.getByRole("menuitem", { name: "Leave board" }).click();

    // Leaving the board on screen takes them home, and the board out of their list.
    await expect(teammatePage).toHaveURL(/\/$/);
    await teammatePage.goto("/board");
    await expect(boardsNav(teammatePage)).toContainText("No boards yet");

    // The owner, with the settings still open, sees them go.
    await expect(settings.getByText(teammate.email, { exact: true })).toHaveCount(0);
    const stored = await readDocument<Board>(request, `boards/${board.boardId}`);
    expect(stored?.collaborators).toEqual([]);
  });

  test("takes a deleted board away from its collaborators too", async ({
    authenticatedPage: page,
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      title: uniqueName("Retired project"),
      collaborators: [teammate.uid],
    });

    const teammatePage = await pageAs(teammate);
    await teammatePage.goto("/board");
    await expect(boardLink(teammatePage, board.title)).toBeVisible();

    await page.goto(`/board/${board.boardId}`);
    const menu = await openBoardOptions(page, board.title);
    await menu.getByRole("menuitem", { name: "Delete" }).click();

    await expect(page).toHaveURL(/\/$/);
    await expect(boardLink(teammatePage, board.title)).toHaveCount(0);
    await expect(boardsNav(teammatePage)).toContainText("No boards yet");
    await expect.poll(() => readDocument(request, `boards/${board.boardId}`)).toBeUndefined();
  });

  test("keeps a board from anyone it isn't shared with, even with its link", async ({
    pageAs,
    request,
    testUser,
    teammate,
    intruder,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      title: uniqueName("Salary review"),
      lists: [{ title: "To Do", tasks: [{ title: "Raise for Tess" }] }],
      collaborators: [teammate.uid],
    });

    const intruderPage = await pageAs(intruder);
    await intruderPage.goto(`/board/${board.boardId}`);

    await expect(intruderPage.getByText("Board not found")).toBeVisible();
    await expect(intruderPage.getByText(board.title)).toHaveCount(0);
    await expect(taskCard(intruderPage, "Raise for Tess")).toHaveCount(0);
    await expect(intruderPage.getByRole("button", { name: "Board settings" })).toHaveCount(0);
  });

  test("tells someone the board isn't theirs to see, rather than blaming their connection", async ({
    pageAs,
    request,
    testUser,
    intruder,
  }) => {
    const board = await seedBoard(request, testUser.uid);

    const intruderPage = await pageAs(intruder);
    await intruderPage.goto(`/board/${board.boardId}`);

    await expect(intruderPage.getByText("Board not found")).toBeVisible();
    await expect(
      intruderPage.getByText("You don't have access to this board, or it doesn't exist."),
    ).toBeVisible();
    await expect(intruderPage.getByText("Couldn't load this board")).toHaveCount(0);
  });

  test("copies the board's link to send to someone", async ({
    authenticatedPage: page,
    browserName,
    context,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid);
    if (browserName === "chromium") {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    }

    await page.goto(`/board/${board.boardId}`);
    const settings = await openBoardSettings(page);
    await settings.getByRole("button", { name: "Copy board link" }).click();

    await expect(settings.getByText("Link copied to clipboard")).toBeVisible();
    // Only Chromium lets a page read the clipboard back.
    if (browserName === "chromium") {
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
    }
  });
});
