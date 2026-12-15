/**
 * Security boundaries around a board's files, its background picture and its tasks' attachments:
 * the board's members can upload and read them, and nobody else can read, replace or delete them,
 * signed in or not.
 *
 * The checks call the Storage emulator directly with each person's ID token, as the web app's
 * Storage SDK does. The rules decide by reading the board from Firestore, so a hole in either shows
 * here. Each refusal is paired with a member making the same call successfully, so a check cannot
 * pass just because the request was malformed.
 */
import { randomUUID } from "node:crypto";

import { type APIRequestContext, type APIResponse } from "@playwright/test";

import { type TestUser } from "../emulator/accounts";
import {
  EMULATOR_ADMIN_TOKEN,
  FIREBASE_PROJECT_ID,
  STORAGE_EMULATOR_HOST,
} from "../emulator/constants";
import { firestoreAs } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { test as base, expect } from "../fixtures/test-fixtures";

const BUCKET_URL = `http://${STORAGE_EMULATOR_HOST}/v0/b/${FIREBASE_PROJECT_ID}.appspot.com/o`;

const ATTACHMENT_CONTENTS = "Minutes of a private meeting.";

/**
 * Calls on the Storage emulator as one person, or as no one, the way the web app's SDK does.
 */
function storageAs(request: APIRequestContext, idToken?: string) {
  const headers: Record<string, string> = idToken ? { Authorization: `Firebase ${idToken}` } : {};
  const objectUrl = (path: string) => `${BUCKET_URL}/${encodeURIComponent(path)}`;
  return {
    upload: (path: string, contents: string, contentType = "text/plain"): Promise<APIResponse> =>
      request.post(`${BUCKET_URL}?name=${encodeURIComponent(path)}`, {
        headers: { ...headers, "Content-Type": contentType },
        data: Buffer.from(contents),
      }),
    download: (path: string): Promise<APIResponse> =>
      request.get(`${objectUrl(path)}?alt=media`, { headers }),
    delete: (path: string): Promise<APIResponse> => request.delete(objectUrl(path), { headers }),
  };
}

const test = base.extend<{
  scene: {
    readonly owner: TestUser;
    readonly collaborator: TestUser;
    readonly outsider: TestUser;
    readonly boardId: string;
    readonly attachment: string;
    readonly background: string;
  };
}>({
  scene: async ({ request, testUser, teammate, intruder }, use) => {
    const { boardId, lists } = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Has an attachment" }] }],
      collaborators: [teammate.uid],
    });
    const taskId = lists[0]?.tasks[0]?.id;
    const attachment = `boards/${boardId}/tasks/${taskId}/attachments/${randomUUID()}.txt`;
    const background = `boards/${boardId}/background.png`;
    const uploaded = await storageAs(request, testUser.idToken).upload(
      attachment,
      ATTACHMENT_CONTENTS,
    );
    expect(uploaded.status(), await uploaded.text()).toBe(200);

    await use({
      owner: testUser,
      collaborator: teammate,
      outsider: intruder,
      boardId,
      attachment,
      background,
    });

    const admin = storageAs(request, EMULATOR_ADMIN_TOKEN);
    await Promise.all([admin.delete(attachment), admin.delete(background)]);
  },
});

test.describe("Security - Board files", () => {
  test("lets the board's members read its attachments and change its background", async ({
    request,
    scene,
  }) => {
    for (const person of [scene.owner, scene.collaborator]) {
      const downloaded = await storageAs(request, person.idToken).download(scene.attachment);
      expect(downloaded.status(), person.name).toBe(200);
      expect(await downloaded.text(), person.name).toBe(ATTACHMENT_CONTENTS);
    }

    const collaborator = storageAs(request, scene.collaborator.idToken);
    expect(
      (await collaborator.upload(scene.background, "not really a picture", "image/png")).status(),
    ).toBe(200);
    expect(
      (await storageAs(request, scene.owner.idToken).download(scene.background)).status(),
    ).toBe(200);
  });

  test("refuses someone the board isn't shared with, or no one signed in, its files", async ({
    request,
    scene,
  }) => {
    for (const [who, storage] of [
      ["outsider", storageAs(request, scene.outsider.idToken)],
      ["signed out", storageAs(request)],
    ] as const) {
      expect((await storage.download(scene.attachment)).status(), who).toBe(403);
      expect((await storage.upload(scene.attachment, "Replaced")).status(), who).toBe(403);
      expect((await storage.upload(scene.background, "Defaced", "image/png")).status(), who).toBe(
        403,
      );
      expect((await storage.delete(scene.attachment)).status(), who).toBe(403);
    }

    const kept = await storageAs(request, scene.owner.idToken).download(scene.attachment);
    expect(await kept.text()).toBe(ATTACHMENT_CONTENTS);
    expect(
      (await storageAs(request, EMULATOR_ADMIN_TOKEN).download(scene.background)).status(),
    ).toBe(404);
  });

  test("shuts a collaborator out of the files once they are taken off the board", async ({
    request,
    scene,
  }) => {
    const collaborator = storageAs(request, scene.collaborator.idToken);
    expect((await collaborator.download(scene.attachment)).status()).toBe(200);

    expect(
      (
        await firestoreAs(request, scene.owner.idToken).update(`boards/${scene.boardId}`, {
          collaborators: [],
        })
      ).status(),
    ).toBe(200);

    expect((await collaborator.download(scene.attachment)).status()).toBe(403);
    expect((await collaborator.delete(scene.attachment)).status()).toBe(403);
  });
});
