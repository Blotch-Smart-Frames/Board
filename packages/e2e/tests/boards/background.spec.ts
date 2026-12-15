/**
 * A board's background picture: uploading one from the board's background menu, which puts the
 * file in Cloud Storage and its address on the board, and removing it again, which takes both
 * away. Everyone who opens the board sees it, so it has to outlast a reload.
 */
import { EMULATOR_ADMIN_TOKEN } from "../emulator/constants";
import { readDocument } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { expect, test } from "../fixtures/test-fixtures";
import { taskCard } from "./board-page";

/**
 * A one-pixel PNG, the smallest picture the upload accepts.
 */
const PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

type StoredBoard = { readonly backgroundImageUrl?: string };

test.describe("Board background", () => {
  test("uploads a background picture, shows it after a reload, and removes it", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Pick a photo" }] }],
    });
    await page.goto(`/board/${board.boardId}`);
    await expect(taskCard(page, "Pick a photo")).toBeVisible();
    const background = page.locator("app-board-background > div").first();
    await expect(background).toHaveCSS("background-image", "none");

    const options = page.getByRole("button", { name: "Board background options" });
    await options.click();
    // With no picture yet, there is nothing to remove.
    await expect(page.getByRole("menuitem", { name: "Remove background" })).toHaveCount(0);
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name: "Upload new image" }).click();
    await (await chooser).setFiles({ name: "beach.png", mimeType: "image/png", buffer: PIXEL_PNG });

    await expect
      .poll(
        async () =>
          (await readDocument<StoredBoard>(request, `boards/${board.boardId}`))?.backgroundImageUrl,
      )
      .toContain(encodeURIComponent(`boards/${board.boardId}/background.png`));
    const url = (await readDocument<StoredBoard>(request, `boards/${board.boardId}`))!
      .backgroundImageUrl!;
    const stored = await request.get(url);
    expect(stored.status()).toBe(200);
    expect(stored.headers()["content-type"]).toBe("image/png");
    expect(await stored.body()).toEqual(PIXEL_PNG);
    const objectUrl = url.split("?")[0] as string;
    const asAdmin = { headers: { Authorization: `Bearer ${EMULATOR_ADMIN_TOKEN}` } };
    expect((await request.get(objectUrl, asAdmin)).status()).toBe(200);

    await expect(background).toHaveCSS("background-image", /background\.png/);
    await page.reload();
    await expect(background).toHaveCSS("background-image", /background\.png/);

    await options.click();
    await page.getByRole("menuitem", { name: "Remove background" }).click();

    await expect(background).toHaveCSS("background-image", "none");
    await expect
      .poll(
        async () =>
          (await readDocument<StoredBoard>(request, `boards/${board.boardId}`))?.backgroundImageUrl,
      )
      .toBeUndefined();
    // The file is gone from Storage, not just from the board.
    expect((await request.get(objectUrl, asAdmin)).status()).toBe(404);
  });
});
