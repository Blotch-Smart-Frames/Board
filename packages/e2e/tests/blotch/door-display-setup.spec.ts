/**
 * Setting up a Blotch frame as a meeting room's door display, from Board.
 *
 * An office admin makes a display key in the room's door display settings and pastes it into
 * the Board Room widget on a Blotch frame; the widget then reads the room with it until the key
 * is revoked. The key is shown once, so these check that what the dialog hands over is a key the
 * display API takes, and that revoking it in the dialog shuts the frame out at once.
 */
import { type RoomApiError, type RoomDisplayKey } from "@blotch/model";

import { fetchDisplay, newBlotchFrame, readDisplay } from "../emulator/blotch-frame";
import { readDocument } from "../emulator/firestore";
import { roomOf, seedOffice } from "../emulator/seed-office";
import { expect, test } from "../fixtures/test-fixtures";
import { getDialog, holdToConfirm } from "../fixtures/util";

test.describe("Door display setup", () => {
  test("an admin makes a key for a frame, which reads the room until the admin revokes it", async ({
    authenticatedPage: page,
    browserName,
    request,
    testUser,
  }) => {
    // Chromium writes to the clipboard only with permission, which a person's click gives in a
    // real browser. Firefox needs only the click.
    if (browserName === "chromium") {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    }
    const office = await seedOffice(request, testUser.uid, { rooms: [{ name: "Thames" }] });
    const room = roomOf(office);

    await page.goto(`/rooms/${room.officeId}`);
    await page.getByRole("button", { name: "Door display for Thames" }).click();
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "Door display" })).toBeVisible();

    await dialog.getByLabel("New key for").fill("Frame by the door");
    await dialog.getByRole("button", { name: "Create key" }).click();
    await expect(dialog.getByRole("status")).toContainText(
      "Copy the key for Frame by the door now. You won't see it again.",
    );
    const key = await dialog.getByLabel("New display key").inputValue();
    expect(key).toMatch(/^bdk_/);
    await dialog.getByRole("button", { name: "Copy" }).click();
    await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
    if (browserName === "chromium") {
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(key);
    }

    // Board keeps only the key's label and its last characters, to tell keys apart by.
    const keys = dialog.getByRole("list", { name: "Display keys" }).getByRole("listitem");
    await expect(keys).toHaveCount(1);
    await expect(keys).toContainText("Frame by the door");
    await expect(keys).toContainText(`bdk_…${key.slice(-4)}`);
    const stored = await readDocument<{ displayKeys: RoomDisplayKey[] }>(
      request,
      `offices/${room.officeId}/rooms/${room.roomId}`,
    );
    expect(JSON.stringify(stored)).not.toContain(key);

    // The key as pasted into the widget.
    expect((await readDisplay(request, key, newBlotchFrame())).room.name).toBe("Thames");

    await holdToConfirm(
      page,
      dialog.getByRole("button", { name: "Hold to revoke the key for Frame by the door" }),
      () => expect(keys).toHaveCount(0),
    );

    const refused = await fetchDisplay(request, key);
    expect(refused.status()).toBe(401);
    expect(((await refused.json()) as RoomApiError).error.code).toBe("invalid_key");
  });
});
