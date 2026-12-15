/**
 * Tasks on the kanban board: adding one to a list, and dragging cards between lists and within
 * one. Where a card is dropped is where it stays, for everyone, so each move is checked after a
 * reload and in Firestore as well as on screen. A list marked as an archive takes the tasks dragged
 * into it out of the active board, and gives them back when they are dragged out again.
 */
import { queryDocuments, readDocument } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import {
  cardTitles,
  dragAndDrop,
  expectDropLeftCardClosed,
  listColumn,
  listDropZone,
  storedTaskTitles,
  taskCard,
} from "./board-page";

type StoredTask = {
  readonly title: string;
  readonly listId: string;
  readonly archive: boolean;
  readonly archivedAt: unknown;
};

test.describe("Tasks on the board", () => {
  test("adds tasks to the list they were added in", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid);
    const inProgress = board.lists[1]!;
    await page.goto(`/board/${board.boardId}`);
    const column = listColumn(page, "In Progress");

    await column.getByRole("button", { name: "Add a task" }).click();
    const title = column.getByRole("textbox", { name: "Task title" });
    // A task needs a title before it can be added.
    await expect(column.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
    await title.fill("Draft the release notes");
    await title.press("Enter");

    await expect(taskCard(column, "Draft the release notes")).toBeVisible();
    await expect(column.getByLabel("1 of 20 tasks")).toBeVisible();

    // The form stays open for the next task, which goes below the first.
    await title.fill("Tag the release");
    await column.getByRole("button", { name: "Add", exact: true }).click();
    await expect
      .poll(() => cardTitles(column))
      .toEqual(["Draft the release notes", "Tag the release"]);
    await expect(taskCard(listColumn(page, "To Do"), "Draft the release notes")).toHaveCount(0);

    const stored = await queryDocuments<StoredTask & { createdBy: string }>(request, "tasks", [], {
      parent: `boards/${board.boardId}`,
    });
    expect(stored.map(({ data }) => data)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: "Draft the release notes",
          listId: inProgress.id,
          archive: false,
          createdBy: testUser.uid,
        }),
        expect.objectContaining({ title: "Tag the release", listId: inProgress.id }),
      ]),
    );
    await expect
      .poll(() => storedTaskTitles(request, board.boardId, inProgress.id))
      .toEqual(["Draft the release notes", "Tag the release"]);
  });

  test("drags a task to another list, and it stays there", async ({
    authenticatedPage: page,
    browserName,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [
        { title: "To Do", tasks: [{ title: "Write tests" }, { title: "Review PR" }] },
        { title: "In Progress", tasks: [{ title: "Refactor auth" }] },
        { title: "Done" },
      ],
    });
    const [todo, inProgress] = board.lists;
    const moved = todo!.tasks[0]!;
    await page.goto(`/board/${board.boardId}`);

    await dragAndDrop(page, taskCard(page, "Write tests"), listDropZone(page, inProgress!.id), {
      at: "end",
    });

    await expect
      .poll(
        async () =>
          (await readDocument<StoredTask>(request, `boards/${board.boardId}/tasks/${moved.id}`))
            ?.listId,
      )
      .toBe(inProgress!.id);
    await expectDropLeftCardClosed(page, browserName);
    await expect
      .poll(() => cardTitles(listColumn(page, "In Progress")))
      .toEqual(["Refactor auth", "Write tests"]);
    await expect.poll(() => cardTitles(listColumn(page, "To Do"))).toEqual(["Review PR"]);

    await page.reload();
    await expect
      .poll(() => cardTitles(listColumn(page, "In Progress")))
      .toEqual(["Refactor auth", "Write tests"]);
    await expect.poll(() => cardTitles(listColumn(page, "To Do"))).toEqual(["Review PR"]);
  });

  test("drags a task into an empty list", async ({
    authenticatedPage: page,
    browserName,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Ship it" }] }, { title: "Done" }],
    });
    await page.goto(`/board/${board.boardId}`);
    const done = listColumn(page, "Done");
    await expect(done.getByText("No tasks yet")).toBeVisible();

    await dragAndDrop(page, taskCard(page, "Ship it"), done.getByText("No tasks yet"));

    await expect
      .poll(() => storedTaskTitles(request, board.boardId, board.lists[1]!.id))
      .toEqual(["Ship it"]);
    await expectDropLeftCardClosed(page, browserName);
    await expect.poll(() => cardTitles(done)).toEqual(["Ship it"]);
    await expect(listColumn(page, "To Do").getByText("No tasks yet")).toBeVisible();
  });

  test("drags a task within its list to change its place, and the order is kept", async ({
    authenticatedPage: page,
    browserName,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [
        { title: "To Do", tasks: [{ title: "First" }, { title: "Second" }, { title: "Third" }] },
      ],
    });
    const todo = board.lists[0]!;
    await page.goto(`/board/${board.boardId}`);
    const column = listColumn(page, "To Do");
    await expect.poll(() => cardTitles(column)).toEqual(["First", "Second", "Third"]);

    await dragAndDrop(page, taskCard(column, "First"), taskCard(column, "Third"), {
      at: { x: 0.5, y: 0.9 },
    });

    await expect
      .poll(() => storedTaskTitles(request, board.boardId, todo.id))
      .toEqual(["Second", "Third", "First"]);
    await expectDropLeftCardClosed(page, browserName);
    await expect.poll(() => cardTitles(column)).toEqual(["Second", "Third", "First"]);

    await dragAndDrop(page, taskCard(column, "Third"), taskCard(column, "Second"), {
      at: { x: 0.5, y: 0.1 },
    });
    await expect
      .poll(() => storedTaskTitles(request, board.boardId, todo.id))
      .toEqual(["Third", "Second", "First"]);
    await expectDropLeftCardClosed(page, browserName);
    await expect.poll(() => cardTitles(column)).toEqual(["Third", "Second", "First"]);

    await page.reload();
    await expect.poll(() => cardTitles(column)).toEqual(["Third", "Second", "First"]);
  });

  test("archives a task dragged into an archive list, and restores it when dragged out", async ({
    authenticatedPage: page,
    browserName,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [
        { title: "To Do", tasks: [{ title: "Close the sprint" }, { title: "Plan the next one" }] },
        { title: "Archive" },
      ],
      archivalListTitles: ["Archive"],
    });
    const [todo, archiveList] = board.lists;
    const task = todo!.tasks[0]!;
    const taskPath = `boards/${board.boardId}/tasks/${task.id}`;
    await page.goto(`/board/${board.boardId}`);
    const archive = listColumn(page, "Archive");
    // An archive list is marked as one, and counts nothing against a limit.
    await expect(archive.getByLabel("Archive list")).toBeVisible();
    await expect(archive.getByLabel(/of 20 tasks/)).toHaveCount(0);
    await expect(archive.getByRole("button", { name: "Add a task" })).toHaveCount(0);

    await dragAndDrop(page, taskCard(page, "Close the sprint"), archive.getByText("No tasks yet"));

    await expect
      .poll(() => readDocument<StoredTask>(request, taskPath))
      .toMatchObject({ listId: archiveList!.id, archive: true });
    expect((await readDocument<StoredTask>(request, taskPath))?.archivedAt).toBeTruthy();
    await expectDropLeftCardClosed(page, browserName);
    // The archive shows a peek at what it holds, and the task has left the active list.
    await expect(taskCard(archive, "Close the sprint")).toBeVisible();
    await expect(listColumn(page, "To Do").getByLabel("1 of 20 tasks")).toBeVisible();
    await page.reload();
    await expect(taskCard(archive, "Close the sprint")).toBeVisible();
    await expect.poll(() => cardTitles(listColumn(page, "To Do"))).toEqual(["Plan the next one"]);

    await dragAndDrop(page, taskCard(archive, "Close the sprint"), listDropZone(page, todo!.id), {
      at: "end",
    });

    await expect
      .poll(() => readDocument<StoredTask>(request, taskPath))
      .toMatchObject({ listId: todo!.id, archive: false, archivedAt: null });
    await expectDropLeftCardClosed(page, browserName);
    await expect
      .poll(() => cardTitles(listColumn(page, "To Do")))
      .toEqual(["Plan the next one", "Close the sprint"]);
    await expect(archive.getByText("No tasks yet")).toBeVisible();
  });
});
