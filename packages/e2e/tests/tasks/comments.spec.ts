/**
 * Talking about a task in its comments: posting one written in Markdown, editing it and deleting
 * it. The task keeps a count of its comments, which its card shows on the board, so each step also
 * checks the count stays in step with the comments themselves.
 *
 * Only its author may change a comment, so a teammate's comment on the same task is shown to the
 * owner without the controls to edit or delete it.
 */
import { randomUUID } from "node:crypto";

import { listDocumentIds, readDocument, seedDocuments } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import { closeDialog, onlyTask, openTask, readTask, taskCard, taskPath } from "./task-dialog";

test.describe("Task comments", () => {
  test("posts, edits and deletes a comment, and the card counts them", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Choose a caterer" }] }],
    });
    const task = onlyTask(board);
    const commentsPath = `${taskPath(board, task.id)}/comments`;
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    await expect(dialog.getByText("No comments yet")).toBeVisible();
    const post = dialog.getByRole("button", { name: "Post", exact: true });
    await expect(post).toBeDisabled();

    await dialog.getByRole("textbox", { name: "Add a comment" }).fill("Shortlist **two** of them");
    await dialog.getByRole("tab", { name: "Preview" }).click();
    await expect(dialog.getByRole("tabpanel", { name: "Preview" }).locator("strong")).toHaveText(
      "two",
    );
    await dialog.getByRole("tab", { name: "Write" }).click();
    await post.click();

    // Posted, the box empties, and the comment shows under its author's name, rendered. The box
    // is checked first: until it empties, its preview renders the same words as the comment.
    await expect(dialog.getByRole("textbox", { name: "Add a comment" })).toHaveValue("");
    await expect(dialog.getByText("No comments yet")).toHaveCount(0);
    await expect(dialog.getByText(testUser.name, { exact: true })).toBeVisible();
    await expect(dialog.getByText("Shortlist two of them")).toBeVisible();
    await expect(dialog.getByText("Shortlist two of them").locator("strong")).toHaveText("two");
    await expect.poll(async () => (await readTask(request, board, task.id))?.commentCount).toBe(1);
    const [commentId] = await listDocumentIds(request, commentsPath);
    expect(await readDocument(request, `${commentsPath}/${commentId}`)).toMatchObject({
      text: "Shortlist **two** of them",
      authorId: testUser.uid,
    });

    await closeDialog(page);
    await expect(taskCard(page, task.title)).toContainText("1");

    const reopened = await openTask(page, task.title);
    await reopened.getByRole("button", { name: "Edit comment" }).click();
    const edit = reopened.getByRole("textbox", { name: "Edit comment" });
    await expect(edit).toHaveValue("Shortlist **two** of them");
    await edit.fill("Shortlist three of them");
    await reopened.getByRole("button", { name: "Save", exact: true }).click();
    await expect(reopened.getByText("Shortlist three of them")).toBeVisible();
    await expect
      .poll(
        async () =>
          (await readDocument<{ text: string }>(request, `${commentsPath}/${commentId}`))?.text,
      )
      .toBe("Shortlist three of them");

    await reopened.getByRole("button", { name: "Delete comment" }).click();
    await expect(reopened.getByText("No comments yet")).toBeVisible();
    await expect.poll(async () => (await readTask(request, board, task.id))?.commentCount).toBe(0);
    expect(await listDocumentIds(request, commentsPath)).toEqual([]);

    await closeDialog(page);
    await expect(taskCard(page, task.title)).toHaveText(task.title);
  });

  test("shows a teammate's comment without the controls to change it", async ({
    request,
    testUser,
    teammate,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Pick the launch date", commentCount: 1 }] }],
      collaborators: [teammate.uid],
    });
    const task = onlyTask(board);
    const now = new Date();
    await seedDocuments(request, {
      [`${taskPath(board, task.id)}/comments/${randomUUID().replaceAll("-", "")}`]: {
        text: "Thursday works for marketing",
        authorId: teammate.uid,
        createdAt: now,
        updatedAt: now,
      },
    });
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    await expect(dialog.getByText("Thursday works for marketing")).toBeVisible();
    await expect(dialog.getByText(teammate.name, { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Edit comment" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Delete comment" })).toHaveCount(0);
  });
});
