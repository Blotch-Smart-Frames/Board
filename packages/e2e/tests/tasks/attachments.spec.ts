/**
 * Attaching pictures and videos to a task. A file goes to Cloud Storage, under the task's board,
 * where the storage rules let only the board's people reach it, and the task records where it is.
 * So each test checks the file in the Storage emulator as well as what the dialog and card show.
 */
import { type APIRequestContext } from "@playwright/test";

import {
  EMULATOR_ADMIN_TOKEN,
  FIREBASE_PROJECT_ID,
  STORAGE_EMULATOR_HOST,
} from "../emulator/constants";
import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import { closeDialog, onlyTask, openTab, openTask, readTask, taskCard } from "./task-dialog";

/**
 * A one-pixel PNG, as small as a real picture gets.
 */
const PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * Whether the Storage emulator holds a file at `path`, asked as the admin.
 */
async function storageHas(request: APIRequestContext, path: string): Promise<boolean> {
  const response = await request.get(
    `http://${STORAGE_EMULATOR_HOST}/v0/b/${FIREBASE_PROJECT_ID}.appspot.com/o/${encodeURIComponent(path)}`,
    { headers: { Authorization: `Bearer ${EMULATOR_ADMIN_TOKEN}` } },
  );
  return response.ok();
}

test.describe("Task attachments", () => {
  test("attaches a picture, shows it full size, and removes it", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Lay out the stand" }] }],
    });
    const task = onlyTask(board);
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    const chooser = page.waitForEvent("filechooser");
    await dialog.getByRole("button", { name: "Add attachment" }).click();
    await (
      await chooser
    ).setFiles({
      name: "floor-plan.png",
      mimeType: "image/png",
      buffer: PIXEL_PNG,
    });

    const preview = dialog.getByRole("button", { name: "View floor-plan.png" });
    await expect(preview).toBeVisible();
    await expect(dialog.getByText(`${PIXEL_PNG.length} B`)).toBeVisible();
    // The picture is served from Storage to the board's people.
    await expect(preview.getByRole("img", { name: "floor-plan.png" })).toHaveJSProperty(
      "naturalWidth",
      1,
    );

    await expect
      .poll(async () => (await readTask(request, board, task.id))?.attachments?.length)
      .toBe(1);
    const [attachment] = (await readTask(request, board, task.id))!.attachments!;
    expect(attachment).toMatchObject({
      fileName: "floor-plan.png",
      fileType: "image/png",
      fileSize: PIXEL_PNG.length,
    });
    expect(attachment!.storagePath).toMatch(
      new RegExp(`^boards/${board.boardId}/tasks/${task.id}/attachments/[^/]+\\.png$`),
    );
    expect(await storageHas(request, attachment!.storagePath)).toBe(true);

    await preview.click();
    const viewer = page.getByRole("dialog", { name: "floor-plan.png" });
    await expect(viewer.getByRole("img", { name: "floor-plan.png" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();

    const history = await openTab(dialog, "History");
    await expect(
      history.getByText(`${testUser.name} added attachment floor-plan.png`),
    ).toBeVisible();
    await openTab(dialog, "Details");

    await closeDialog(page);
    await expect(taskCard(page, task.title)).toContainText("1");

    const reopened = await openTask(page, task.title);
    await reopened.getByRole("button", { name: "Delete attachment" }).click();
    await expect(reopened.getByRole("button", { name: "View floor-plan.png" })).toHaveCount(0);
    await expect
      .poll(async () => (await readTask(request, board, task.id))?.attachments)
      .toEqual([]);
    await expect.poll(() => storageHas(request, attachment!.storagePath)).toBe(false);

    const reopenedHistory = await openTab(reopened, "History");
    await expect(
      reopenedHistory.getByText(`${testUser.name} removed attachment floor-plan.png`),
    ).toBeVisible();
  });

  test("refuses a file that is neither a picture nor a video", async ({
    request,
    testUser,
    authenticatedPage: page,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Share the minutes" }] }],
    });
    const task = onlyTask(board);
    await page.goto(`/board/${board.boardId}`);

    const dialog = await openTask(page, task.title);
    const chooser = page.waitForEvent("filechooser");
    await dialog.getByRole("button", { name: "Add attachment" }).click();
    await (
      await chooser
    ).setFiles({
      name: "minutes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Nothing was decided."),
    });

    await expect(
      dialog.getByText("Only images and videos are allowed as attachments."),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "View minutes.txt" })).toHaveCount(0);
    expect((await readTask(request, board, task.id))?.attachments).toEqual([]);
  });
});
