/**
 * The sidebar of boards on the board page: making, renaming, deleting and opening boards, filing
 * them into folders and putting them in order. The layout is each person's own, kept beside their
 * profile, so it has to survive a reload as they left it.
 */
import { listDocumentIds, queryDocuments, readDocument } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { expect, test, TRIGGER_TIMEOUT } from "../fixtures/test-fixtures";
import { getDialog, uniqueName } from "../fixtures/util";
import {
  boardsNav,
  chooseBoardOption,
  listColumn,
  sidebarBoardTitles,
  taskCard,
} from "./board-page";

type BoardPreferences = {
  readonly boards?: Record<string, string>;
  readonly folders?: Record<string, { name: string; order: string; collapsed?: boolean }>;
  readonly boardFolders?: Record<string, string>;
};

const preferencesPath = (uid: string) => `users/${uid}/preferences/boardOrder`;

test.describe("Boards sidebar", () => {
  test("creates a board from the sidebar, opens it, and gives it the default labels", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const title = uniqueName("Launch plan");
    await page.goto("/board");
    await expect(page.getByText("No boards yet. Create your first board")).toBeVisible();

    await page.getByRole("button", { name: "Create board" }).click();
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "Create new board" })).toBeVisible();
    // A board needs a name before it can be made.
    await expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
    await dialog.getByRole("textbox", { name: "Board title" }).fill(title);
    await dialog.getByRole("button", { name: "Create" }).click();

    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/board\/[^/]+$/);
    const boardId = page.url().split("/").pop() as string;
    await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
    await expect(boardsNav(page).getByRole("link", { name: title })).toHaveAttribute(
      "aria-current",
      "page",
    );

    // It's made in the organization being worked in, for its people alone.
    expect(await readDocument(request, `boards/${boardId}`)).toMatchObject({
      title,
      ownerId: testUser.uid,
      orgId: testUser.uid,
      visibility: "private",
      collaborators: [],
    });
    await expect
      .poll(async () => {
        const labels = await queryDocuments<{ name: string }>(request, "labels", [], {
          parent: `boards/${boardId}`,
        });
        return labels.map(({ data }) => data.name).sort();
      })
      .toEqual(["Favorite", "Hot", "Idea", "Important", "Urgent", "Watching"]);

    // A new board starts empty, and offers to make its first list.
    await expect(page.getByText("No lists yet")).toBeVisible();
    await page.getByRole("button", { name: "Create list" }).click();
    await expect(listColumn(page, "New list")).toBeVisible();
    await expect
      .poll(async () => {
        const lists = await queryDocuments<{ title: string }>(request, "lists", [], {
          parent: `boards/${boardId}`,
        });
        return lists.map(({ data }) => data.title);
      })
      .toEqual(["New list"]);
  });

  test("renames a board from its menu", async ({ authenticatedPage: page, request, testUser }) => {
    const board = await seedBoard(request, testUser.uid, { title: uniqueName("Old name") });
    const renamed = uniqueName("New name");
    await page.goto(`/board/${board.boardId}`);

    await chooseBoardOption(page, board.title, "Rename");
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "Rename board" })).toBeVisible();
    const field = dialog.getByRole("textbox", { name: "Board title" });
    await expect(field).toHaveValue(board.title);
    await field.fill(renamed);
    await dialog.getByRole("button", { name: "Rename" }).click();

    await expect(dialog).toHaveCount(0);
    await expect(boardsNav(page).getByRole("link", { name: renamed })).toBeVisible();
    await expect(page.getByRole("heading", { name: renamed, level: 1 })).toBeVisible();
    await expect
      .poll(
        async () =>
          (await readDocument<{ title: string }>(request, `boards/${board.boardId}`))?.title,
      )
      .toBe(renamed);
  });

  test("deletes the board on screen and goes back to the dashboard", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const kept = await seedBoard(request, testUser.uid, { title: uniqueName("Kept") });
    const doomed = await seedBoard(request, testUser.uid, {
      title: uniqueName("Doomed"),
      lists: [{ title: "To Do", tasks: [{ title: "Never finished" }] }],
      labels: [{ name: "Bug", color: "#EF4444" }],
    });
    await page.goto(`/board/${doomed.boardId}`);
    await expect(page.getByRole("heading", { name: doomed.title, level: 1 })).toBeVisible();

    await chooseBoardOption(page, doomed.title, "Delete");

    await expect(page).toHaveURL(/\/$/);
    await expect.poll(() => readDocument(request, `boards/${doomed.boardId}`)).toBeUndefined();
    expect(await readDocument(request, `boards/${kept.boardId}`)).toBeDefined();
    // Everything beneath the board goes with it, cleared away after the board itself.
    await expect
      .poll(
        async () => ({
          lists: await listDocumentIds(request, `boards/${doomed.boardId}/lists`),
          tasks: await listDocumentIds(request, `boards/${doomed.boardId}/tasks`),
          labels: await listDocumentIds(request, `boards/${doomed.boardId}/labels`),
        }),
        { timeout: TRIGGER_TIMEOUT },
      )
      .toEqual({ lists: [], tasks: [], labels: [] });

    await page.goto("/board");
    await expect(boardsNav(page).getByRole("link", { name: kept.title })).toBeVisible();
    await expect(boardsNav(page).getByRole("link", { name: doomed.title })).toHaveCount(0);
  });

  test("switches between boards from the sidebar", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const first = await seedBoard(request, testUser.uid, {
      title: uniqueName("Marketing"),
      lists: [{ title: "Ideas", tasks: [{ title: "Write the newsletter" }] }],
    });
    const second = await seedBoard(request, testUser.uid, {
      title: uniqueName("Engineering"),
      lists: [{ title: "Backlog", tasks: [{ title: "Fix the login bug" }] }],
    });
    await page.goto(`/board/${first.boardId}`);
    await expect(taskCard(page, "Write the newsletter")).toBeVisible();

    await boardsNav(page).getByRole("link", { name: second.title }).click();

    await expect(page).toHaveURL(new RegExp(`/board/${second.boardId}$`));
    await expect(page.getByRole("heading", { name: second.title, level: 1 })).toBeVisible();
    await expect(taskCard(page, "Fix the login bug")).toBeVisible();
    await expect(taskCard(page, "Write the newsletter")).toHaveCount(0);
    await expect(boardsNav(page).getByRole("link", { name: second.title })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(boardsNav(page).getByRole("link", { name: first.title })).not.toHaveAttribute(
      "aria-current",
      "page",
    );

    await page.goBack();
    await expect(taskCard(page, "Write the newsletter")).toBeVisible();
  });

  test("files boards into a folder, and the folder survives a reload as it was left", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const filed = await seedBoard(request, testUser.uid, { title: uniqueName("Filed") });
    const loose = await seedBoard(request, testUser.uid, { title: uniqueName("Loose") });
    const folderName = uniqueName("Clients");
    await page.goto("/board");
    await expect(boardsNav(page).getByRole("link", { name: filed.title })).toBeVisible();

    await page.getByRole("button", { name: "New folder" }).click();
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "New folder" })).toBeVisible();
    await dialog.getByRole("textbox", { name: "Folder name" }).fill(folderName);
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog).toHaveCount(0);

    const folder = boardsNav(page).getByRole("group", { name: folderName });
    await expect(folder.getByText("No boards in this folder")).toBeVisible();

    await page.getByRole("button", { name: `Options for ${filed.title}`, exact: true }).click();
    // The folder menu opens as the pointer rests on its item, as a submenu does.
    await page.getByRole("menuitem", { name: "Move to folder" }).hover();
    await page.getByRole("menuitem", { name: folderName }).click();

    await expect(folder.getByRole("link", { name: filed.title })).toBeVisible();
    await expect(folder.getByRole("link", { name: loose.title })).toHaveCount(0);
    // The folder's row says how many boards it holds, for a screen reader.
    const folderToggle = boardsNav(page).getByRole("button", {
      name: new RegExp(`^${folderName}\\s*, 1 board$`),
    });
    await expect(folderToggle).toHaveAttribute("aria-expanded", "true");

    // Folding the folder hides its boards but keeps them in it.
    await folderToggle.click();
    await expect(folderToggle).toHaveAttribute("aria-expanded", "false");
    await expect(boardsNav(page).getByRole("link", { name: filed.title })).toHaveCount(0);

    await expect
      .poll(async () => {
        const preferences = await readDocument<BoardPreferences>(
          request,
          preferencesPath(testUser.uid),
        );
        const folderId = preferences?.boardFolders?.[filed.boardId];
        return folderId ? preferences?.folders?.[folderId] : undefined;
      })
      .toMatchObject({ name: folderName, collapsed: true });

    await page.reload();
    await expect(folderToggle).toHaveAttribute("aria-expanded", "false");
    await folderToggle.click();
    await expect(folder.getByRole("link", { name: filed.title })).toBeVisible();
    await expect(boardsNav(page).getByRole("link", { name: loose.title })).toBeVisible();
  });

  test("renames and deletes a folder, and deleting it keeps its boards", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, { title: uniqueName("Filed") });
    const folderName = uniqueName("Archive");
    const renamed = uniqueName("Old work");
    await page.goto("/board");

    // "New folder…" from a board's menu makes the folder with the board already in it.
    await page.getByRole("button", { name: `Options for ${board.title}`, exact: true }).click();
    // The folder menu opens as the pointer rests on its item, as a submenu does.
    await page.getByRole("menuitem", { name: "Move to folder" }).hover();
    await page.getByRole("menuitem", { name: "New folder…" }).click();
    const dialog = getDialog(page);
    await dialog.getByRole("textbox", { name: "Folder name" }).fill(folderName);
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(
      boardsNav(page).getByRole("group", { name: folderName }).getByRole("link", {
        name: board.title,
      }),
    ).toBeVisible();

    await page
      .getByRole("button", { name: `Options for folder ${folderName}`, exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const field = dialog.getByRole("textbox", { name: "Folder name" });
    await expect(field).toHaveValue(folderName);
    await field.fill(renamed);
    await dialog.getByRole("button", { name: "Rename" }).click();
    const folder = boardsNav(page).getByRole("group", { name: renamed });
    await expect(folder.getByRole("link", { name: board.title })).toBeVisible();

    await page.getByRole("button", { name: `Options for folder ${renamed}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Delete folder" }).click();

    await expect(folder).toHaveCount(0);
    await expect(boardsNav(page).getByRole("link", { name: board.title })).toBeVisible();
    await expect
      .poll(async () => {
        const preferences = await readDocument<BoardPreferences>(
          request,
          preferencesPath(testUser.uid),
        );
        return {
          folders: Object.keys(preferences?.folders ?? {}),
          filed: preferences?.boardFolders?.[board.boardId],
        };
      })
      .toEqual({ folders: [], filed: undefined });
    expect(await readDocument(request, `boards/${board.boardId}`)).toBeDefined();
  });

  test("moves a board up and down the sidebar, and the order survives a reload", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    for (const name of ["Alpha", "Bravo", "Charlie"]) {
      await seedBoard(request, testUser.uid, { title: uniqueName(name) });
    }
    await page.goto("/board");
    await expect(boardsNav(page).getByRole("link")).toHaveCount(3);
    const [top, middle, bottom] = await sidebarBoardTitles(page);

    // The top board can only go down, and the bottom one only up.
    await page.getByRole("button", { name: `Options for ${top}`, exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Move up" })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Move down" }).click();
    await expect.poll(() => sidebarBoardTitles(page)).toEqual([middle, top, bottom]);

    await page.getByRole("button", { name: `Options for ${bottom}`, exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Move down" })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Move up" }).click();
    await expect.poll(() => sidebarBoardTitles(page)).toEqual([middle, bottom, top]);

    await expect
      .poll(
        async () =>
          Object.keys(
            (await readDocument<BoardPreferences>(request, preferencesPath(testUser.uid)))
              ?.boards ?? {},
          ).length,
      )
      .toBe(3);
    await page.reload();
    await expect.poll(() => sidebarBoardTitles(page)).toEqual([middle, bottom, top]);
  });
});
