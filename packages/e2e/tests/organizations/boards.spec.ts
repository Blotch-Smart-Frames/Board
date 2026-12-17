/**
 * Boards in an organization: opened to everyone in it, shared with someone picked from it, people
 * from outside it marked, roles that may not make boards or share them outside, and someone who
 * leaves taken off its boards.
 */
import { type Board } from "@blotch/model";
import { type Page } from "@playwright/test";

import { readDocument, seedDocuments } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { addToOrganization, seedOrganization } from "../emulator/seed-organization";
import { boardLink, openBoardSettings, taskCard } from "../collaboration/board-page";
import { expect, test, TRIGGER_TIMEOUT } from "../fixtures/test-fixtures";
import { signInFromSignInPage, uniqueName } from "../fixtures/util";
import { openTask } from "../tasks/task-dialog";

/** The button that opens the account menu, named for the organization being worked in. */
const accountButton = (page: Page) => page.getByRole("button", { name: /^Account menu/ });

const readBoard = (request: Parameters<typeof readDocument>[0], boardId: string) =>
  readDocument<Board>(request, `boards/${boardId}`);

test.describe("Boards in an organization", () => {
  test("opens a board to everyone in its organization, and to no one outside it", async ({
    authenticatedPage: page,
    pageAs,
    request,
    testUser,
    teammate,
    intruder,
  }) => {
    await addToOrganization(request, testUser.uid, teammate.uid);
    const board = await seedBoard(request, testUser.uid, {
      title: uniqueName("Launch plan"),
      lists: [{ title: "To Do", tasks: [{ title: "Book the venue" }] }],
    });

    // A new board is its people's alone, even to the rest of the organization.
    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/board/${board.boardId}`);
    await expect(teammatePage.getByText("Board not found")).toBeVisible();

    await page.goto(`/board/${board.boardId}`);
    const settings = await openBoardSettings(page);
    const open = settings.getByRole("switch", {
      name: "Everyone in Test's organization can open it",
    });
    await expect(open).not.toBeChecked();
    await open.click();
    await expect(open).toBeChecked();
    await expect
      .poll(async () => (await readBoard(request, board.boardId))?.visibility)
      .toBe("organization");

    // The link takes the teammate, working in an organization of their own, into this one.
    await teammatePage.reload();
    await expect(taskCard(teammatePage, "Book the venue")).toBeVisible();
    await expect(accountButton(teammatePage)).toHaveAccessibleName(
      "Account menu, in Test's organization",
    );
    await expect(boardLink(teammatePage, board.title)).toBeVisible();
    // They work on it, but who it's shared with stays with its people.
    const theirSettings = await openBoardSettings(teammatePage);
    await expect(
      theirSettings.getByText(
        /You can open this board because it's open to everyone in Test's organization/,
      ),
    ).toBeVisible();
    await expect(theirSettings.getByRole("switch")).toHaveCount(0);
    await expect(theirSettings.getByRole("textbox", { name: "Invite by email" })).toHaveCount(0);
    await teammatePage.keyboard.press("Escape");

    const intruderPage = await pageAs(intruder);
    await intruderPage.goto(`/board/${board.boardId}`);
    await expect(intruderPage.getByText("Board not found")).toBeVisible();
    await expect(taskCard(intruderPage, "Book the venue")).toHaveCount(0);

    // Kept to its people again, it leaves the teammate's list.
    await open.click();
    await expect(open).not.toBeChecked();
    await expect(boardLink(teammatePage, board.title)).toHaveCount(0);
  });

  test("shares a board with someone picked from its organization, and marks anyone from outside", async ({
    authenticatedPage: page,
    request,
    testUser,
    teammate,
    intruder,
  }) => {
    await addToOrganization(request, testUser.uid, teammate.uid);
    const board = await seedBoard(request, testUser.uid, {
      title: uniqueName("Hiring"),
      lists: [{ title: "To Do", tasks: [{ title: "Write the job ad" }] }],
    });

    await page.goto(`/board/${board.boardId}`);
    const settings = await openBoardSettings(page);
    await settings
      .getByRole("combobox", { name: "Someone from Test's organization to share it with" })
      .click();
    await page.getByRole("option", { name: teammate.name }).click();
    await settings.getByRole("button", { name: "Share", exact: true }).click();
    await expect(settings.getByText(`Shared with ${teammate.name}`)).toBeVisible();
    // Everyone in the organization has it now, so there's no one left to pick.
    await expect(settings.getByRole("combobox", { name: /^Someone from/ })).toHaveCount(0);

    await settings.getByRole("textbox", { name: "Invite by email" }).fill(intruder.email);
    await settings.getByRole("button", { name: "Invite" }).click();
    await expect(
      settings.getByText(`Shared with ${intruder.email}, from outside Test's organization`),
    ).toBeVisible();
    const row = (email: string) => settings.getByRole("listitem").filter({ hasText: email });
    await expect(row(intruder.email)).toContainText("External");
    await expect(row(teammate.email)).not.toContainText("External");
    await expect
      .poll(async () => (await readBoard(request, board.boardId))?.collaborators)
      .toEqual([teammate.uid, intruder.uid]);
    await page.keyboard.press("Escape");

    // Their tasks can go to either, and the one from outside is marked there too.
    const dialog = await openTask(page, "Write the job ad");
    await dialog.getByRole("button", { name: "Edit assignees" }).click();
    await expect(
      dialog.getByRole("checkbox", { name: `Assign ${teammate.name}`, exact: true }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("checkbox", { name: `Assign ${intruder.name}, from outside`, exact: true }),
    ).toBeVisible();
  });

  test("keeps a role without the permissions from making boards, or sharing them outside", async ({
    page,
    request,
    testUser,
    teammate,
    intruder,
    leftovers,
  }) => {
    const orgId = await seedOrganization(request, teammate.uid, {
      name: "Acme Robotics",
      members: { [testUser.uid]: "r-visitors" },
    });
    leftovers.push(`organizations/${orgId}`);
    const now = new Date();
    await seedDocuments(request, {
      [`organizations/${orgId}/roles/r-visitors`]: {
        name: "Visitors",
        permissions: ["rooms.book"],
        createdAt: now,
        updatedAt: now,
      },
    });
    const board = await seedBoard(request, teammate.uid, {
      orgId,
      title: uniqueName("Roadmap"),
      collaborators: [testUser.uid],
    });
    await page.addInitScript(
      ([key, id]) => window.localStorage.setItem(key!, id!),
      [`board.organization.${testUser.uid}`, orgId],
    );
    await signInFromSignInPage(page, testUser);

    await page.goto(`/board/${board.boardId}`);
    await expect(accountButton(page)).toHaveAccessibleName("Account menu, in Acme Robotics");
    const create = page.getByRole("button", { name: "Create board" });
    await expect(create).toBeDisabled();
    await expect(create).toHaveAttribute(
      "title",
      "Your role in this organization can't create boards",
    );

    const settings = await openBoardSettings(page);
    await settings.getByRole("textbox", { name: "Invite by email" }).fill(intruder.email);
    await settings.getByRole("button", { name: "Invite" }).click();
    await expect(
      settings.getByText(
        `${intruder.email} isn't in Acme Robotics, and your role can't add people from outside it.`,
      ),
    ).toBeVisible();
    expect((await readBoard(request, board.boardId))?.collaborators).toEqual([testUser.uid]);
  });

  test("takes someone who leaves the organization off its boards, and hands theirs to its owner", async ({
    authenticatedPage: page,
    request,
    testUser,
    teammate,
  }) => {
    test.setTimeout(2 * TRIGGER_TIMEOUT);
    await addToOrganization(request, testUser.uid, teammate.uid);
    const shared = await seedBoard(request, testUser.uid, {
      title: uniqueName("Budget"),
      collaborators: [teammate.uid],
    });
    const theirs = await seedBoard(request, teammate.uid, {
      orgId: testUser.uid,
      title: uniqueName("Their notes"),
      collaborators: [testUser.uid],
    });
    // A board of theirs in their own organization stays theirs.
    const elsewhere = await seedBoard(request, teammate.uid, { title: uniqueName("Side project") });
    // Only boards from before they leave are taken from them, and the emulator dates their leaving
    // only to the second. A full second on, they leave in a later one than the boards were made in.
    await new Promise((resolve) => setTimeout(resolve, 1_000));

    await page.goto("/organization");
    await page.getByRole("tab", { name: "Members" }).click();
    await page
      .getByRole("button", { name: `Remove ${teammate.name} from the organization` })
      .click();

    await expect
      .poll(async () => (await readBoard(request, shared.boardId))?.collaborators, {
        timeout: TRIGGER_TIMEOUT,
      })
      .toEqual([]);
    await expect
      .poll(
        async () => {
          const board = await readBoard(request, theirs.boardId);
          return { ownerId: board?.ownerId, collaborators: board?.collaborators };
        },
        { timeout: TRIGGER_TIMEOUT },
      )
      .toEqual({ ownerId: testUser.uid, collaborators: [] });
    expect((await readBoard(request, elsewhere.boardId))?.ownerId).toBe(teammate.uid);

    // The owner finds the board handed to them with their own.
    await page.goto("/board");
    await expect(boardLink(page, theirs.title)).toBeVisible();
  });
});
