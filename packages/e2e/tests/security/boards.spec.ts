/**
 * Security boundaries around boards: someone a board isn't shared with can never read or change
 * anything on it, and a collaborator can do what the app lets them, working on tasks and sharing
 * the board, but can't take the board from its owner.
 *
 * Most checks call Firestore directly with each person's ID token. The app only ever asks for
 * boards its user is on, so driving it would hide a hole in the rules rather than expose one. Each
 * refusal is paired with someone allowed making the same call successfully, so a check cannot pass
 * just because the request was malformed.
 */
import { randomUUID } from "node:crypto";

import { type TestUser } from "../emulator/accounts";
import {
  deleteDocumentTree,
  firestoreAs,
  readDocument,
  seedDocuments,
} from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { addToOrganization } from "../emulator/seed-organization";
import { test as base, expect } from "../fixtures/test-fixtures";

/**
 * Names only the owner's board carries, so finding either on screen means it leaked.
 */
const BOARD_TITLE = "E2E Private Board";
const TASK_TITLE = "E2E Private Task";

const test = base.extend<{
  scene: {
    readonly owner: TestUser;
    readonly collaborator: TestUser;
    readonly outsider: TestUser;
    readonly boardId: string;
    readonly board: string;
    readonly task: string;
    readonly ownerComment: string;
    readonly collaboratorComment: string;
    readonly history: string;
    /**
     * Every document on the board, each of which only its members may read.
     */
    readonly documentPaths: readonly string[];
    /**
     * Every collection on the board, each of which only its members may list.
     */
    readonly collectionPaths: readonly string[];
  };
}>({
  scene: async ({ request, testUser, teammate, intruder }, use) => {
    const { boardId, lists, labels } = await seedBoard(request, testUser.uid, {
      title: BOARD_TITLE,
      lists: [{ title: "To Do", tasks: [{ title: TASK_TITLE }] }, { title: "Done" }],
      labels: [{ name: "Confidential", color: "#EF4444" }],
      collaborators: [teammate.uid],
    });
    // The collaborator works in the owner's organization, as a teammate does.
    await addToOrganization(request, testUser.uid, teammate.uid);
    const board = `boards/${boardId}`;
    const task = `${board}/tasks/${lists[0]?.tasks[0]?.id}`;
    const now = new Date();
    const ownerComment = `${task}/comments/from-the-owner`;
    const collaboratorComment = `${task}/comments/from-the-collaborator`;
    const history = `${task}/history/created`;
    const sprint = `${board}/sprints/first-sprint`;
    await seedDocuments(request, {
      [ownerComment]: {
        text: "From the owner",
        authorId: testUser.uid,
        createdAt: now,
        updatedAt: now,
      },
      [collaboratorComment]: {
        text: "From the collaborator",
        authorId: teammate.uid,
        createdAt: now,
        updatedAt: now,
      },
      [history]: { action: "field_changed", field: "title", userId: testUser.uid, createdAt: now },
      [sprint]: {
        name: "Sprint 1",
        startDate: now,
        endDate: new Date(now.getTime() + 14 * 24 * 60 * 60_000),
        order: "a0",
        createdAt: now,
        updatedAt: now,
      },
    });

    await use({
      owner: testUser,
      collaborator: teammate,
      outsider: intruder,
      boardId,
      board,
      task,
      ownerComment,
      collaboratorComment,
      history,
      documentPaths: [
        board,
        `${board}/lists/${lists[0]?.id}`,
        task,
        ownerComment,
        history,
        `${board}/labels/${labels[0]?.id}`,
        sprint,
      ],
      collectionPaths: [
        `${board}/lists`,
        `${board}/tasks`,
        `${task}/comments`,
        `${task}/history`,
        `${board}/labels`,
        `${board}/sprints`,
      ],
    });

    // Some tests hand the board to someone else, out of reach of the owner's own clean-up, and
    // some delete it, setting off the function that clears up beneath it.
    await deleteDocumentTree(request, board);
  },
});

test.describe("Security - Board access", () => {
  test("lets the owner and a collaborator read everything on the board", async ({
    request,
    scene,
  }) => {
    for (const person of [scene.owner, scene.collaborator]) {
      const session = firestoreAs(request, person.idToken);
      for (const path of scene.documentPaths) {
        expect((await session.get(path)).status(), `${person.name}: ${path}`).toBe(200);
      }
      for (const path of scene.collectionPaths) {
        expect((await session.list(path)).status(), `${person.name}: ${path}`).toBe(200);
      }
    }
  });

  test("refuses someone the board isn't shared with every document on it", async ({
    request,
    scene,
  }) => {
    const outsider = firestoreAs(request, scene.outsider.idToken);

    for (const path of scene.documentPaths) {
      expect((await outsider.get(path)).status(), path).toBe(403);
    }
    for (const path of scene.collectionPaths) {
      expect((await outsider.list(path)).status(), path).toBe(403);
    }
    // Nor can they read the whole collection of boards to find it.
    expect((await outsider.list("boards")).status()).toBe(403);
  });

  test("refuses someone the board isn't shared with any change to it", async ({
    request,
    scene,
  }) => {
    const outsider = firestoreAs(request, scene.outsider.idToken);
    const now = new Date();

    expect((await outsider.update(scene.board, { title: "Renamed by an outsider" })).status()).toBe(
      403,
    );
    expect((await outsider.update(scene.task, { title: "Changed by an outsider" })).status()).toBe(
      403,
    );
    expect(
      (
        await outsider.set(`${scene.board}/lists/planted`, {
          title: "Planted",
          order: "z0",
          createdAt: now,
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await outsider.set(`${scene.task}/comments/planted`, {
          text: "Planted",
          authorId: scene.outsider.uid,
          createdAt: now,
          updatedAt: now,
        })
      ).status(),
    ).toBe(403);
    expect((await outsider.delete(scene.ownerComment)).status()).toBe(403);
    expect((await outsider.delete(scene.task)).status()).toBe(403);
    expect((await outsider.delete(scene.board)).status()).toBe(403);

    expect(await readDocument(request, scene.board)).toMatchObject({ title: BOARD_TITLE });
    expect(await readDocument(request, scene.task)).toMatchObject({ title: TASK_TITLE });
    expect(await readDocument(request, scene.ownerComment)).toBeDefined();
    expect(await readDocument(request, `${scene.board}/lists/planted`)).toBeUndefined();
  });

  test("refuses someone who adds themselves to a board they weren't given", async ({
    request,
    scene,
  }) => {
    const outsider = firestoreAs(request, scene.outsider.idToken);

    const joined = await outsider.arrayUnion(scene.board, "collaborators", [scene.outsider.uid]);
    expect(joined.status()).toBe(403);
    expect((await outsider.get(scene.board)).status()).toBe(403);

    // The same change made by the owner is how the board is shared.
    const shared = await firestoreAs(request, scene.owner.idToken).arrayUnion(
      scene.board,
      "collaborators",
      [scene.outsider.uid],
    );
    expect(shared.status()).toBe(200);
    expect((await outsider.get(scene.board)).status()).toBe(200);
  });

  test("refuses a board made in someone else's name", async ({ request, scene, leftovers }) => {
    const outsider = firestoreAs(request, scene.outsider.idToken);
    const now = new Date();
    const board = {
      title: "Made for someone else",
      orgId: scene.outsider.uid,
      visibility: "private",
      collaborators: [],
      createdAt: now,
      updatedAt: now,
    };

    const forged = `boards/e2e-forged-${randomUUID()}`;
    leftovers.push(forged);
    expect((await outsider.set(forged, { ...board, ownerId: scene.owner.uid })).status()).toBe(403);
    expect(await readDocument(request, forged)).toBeUndefined();

    const own = `boards/e2e-own-${randomUUID()}`;
    leftovers.push(own);
    expect((await outsider.set(own, { ...board, ownerId: scene.outsider.uid })).status()).toBe(200);
  });

  test("refuses a board that starts out shared with someone", async ({
    request,
    scene,
    leftovers,
  }) => {
    const outsider = firestoreAs(request, scene.outsider.idToken);
    const now = new Date();
    const board = {
      title: "Shared from the start",
      ownerId: scene.outsider.uid,
      orgId: scene.outsider.uid,
      visibility: "private",
      createdAt: now,
      updatedAt: now,
    };

    // A board is shared from its settings once it exists, so it never turns up in someone's list
    // unasked.
    const shared = `boards/e2e-shared-${randomUUID()}`;
    leftovers.push(shared);
    expect(
      (await outsider.set(shared, { ...board, collaborators: [scene.owner.uid] })).status(),
    ).toBe(403);
    expect(await readDocument(request, shared)).toBeUndefined();

    const unshared = `boards/e2e-unshared-${randomUUID()}`;
    leftovers.push(unshared);
    expect((await outsider.set(unshared, { ...board, collaborators: [] })).status()).toBe(200);
  });

  test("shows someone the board isn't shared with nothing of it in the app", async ({
    pageAs,
    scene,
  }) => {
    const page = await pageAs(scene.outsider);
    await page.goto(`/board/${scene.boardId}`);

    // Once the page says it can't show the board, it has had its chance to load it.
    await expect(page.getByRole("heading", { name: "Board not found" })).toBeVisible();
    await expect(page.getByText(BOARD_TITLE)).toHaveCount(0);
    await expect(page.getByText(TASK_TITLE)).toHaveCount(0);
  });
});

test.describe("Security - Collaborators", () => {
  test("lets a collaborator work on tasks and share the board, as the app lets them", async ({
    request,
    scene,
  }) => {
    const collaborator = firestoreAs(request, scene.collaborator.idToken);

    expect(
      (await collaborator.update(scene.task, { title: "Edited by the collaborator" })).status(),
    ).toBe(200);
    // The board's settings let every member invite others, not only its owner.
    expect(
      (await collaborator.arrayUnion(scene.board, "collaborators", [scene.outsider.uid])).status(),
    ).toBe(200);
    expect((await firestoreAs(request, scene.outsider.idToken).get(scene.board)).status()).toBe(
      200,
    );
  });

  test("keeps each task in the name of whoever added it, and its escalation to the functions", async ({
    request,
    scene,
  }) => {
    const collaborator = firestoreAs(request, scene.collaborator.idToken);
    const now = new Date();
    // As the app adds a task.
    const task = (createdBy: string) => ({
      listId: "planted",
      title: "Added by the collaborator",
      description: "",
      order: "z0",
      startDate: null,
      dueDate: null,
      calendarEventId: null,
      calendarSyncEnabled: false,
      archive: false,
      archivedAt: null,
      createdBy,
      assignedTo: [],
      labelIds: [],
      color: null,
      attachments: [],
      commentCount: 0,
      createdAt: now,
      updatedAt: now,
    });

    const asTheOwner = `${scene.board}/tasks/e2e-${randomUUID()}`;
    expect((await collaborator.set(asTheOwner, task(scene.owner.uid))).status()).toBe(403);
    expect(await readDocument(request, asTheOwner)).toBeUndefined();
    const asThemselves = `${scene.board}/tasks/e2e-${randomUUID()}`;
    expect((await collaborator.set(asThemselves, task(scene.collaborator.uid))).status()).toBe(200);

    // Who added a task stays as it was, and only the escalatePastDue function escalates it.
    expect(
      (await collaborator.update(scene.task, { createdBy: scene.collaborator.uid })).status(),
    ).toBe(403);
    expect((await collaborator.update(scene.task, { escalation: "none" })).status()).toBe(403);
    expect(await readDocument(request, scene.task)).toMatchObject({ createdBy: scene.owner.uid });
    expect(
      (await collaborator.update(scene.task, { title: "Renamed", updatedAt: now })).status(),
    ).toBe(200);
  });

  test("keeps deleting the board to its owner", async ({ request, scene }) => {
    const collaborator = firestoreAs(request, scene.collaborator.idToken);

    expect((await collaborator.delete(scene.board)).status()).toBe(403);
    expect(await readDocument(request, scene.board)).toBeDefined();

    expect((await firestoreAs(request, scene.owner.idToken).delete(scene.board)).status()).toBe(
      200,
    );
    expect(await readDocument(request, scene.board)).toBeUndefined();
  });

  test("keeps each comment its author's to edit, and its author's or the owner's to delete", async ({
    request,
    scene,
  }) => {
    const collaborator = firestoreAs(request, scene.collaborator.idToken);
    const owner = firestoreAs(request, scene.owner.idToken);
    const now = new Date();

    expect((await collaborator.update(scene.ownerComment, { text: "Rewritten" })).status()).toBe(
      403,
    );
    expect((await collaborator.delete(scene.ownerComment)).status()).toBe(403);
    expect(await readDocument(request, scene.ownerComment)).toMatchObject({
      text: "From the owner",
    });
    expect(
      (await collaborator.update(scene.collaboratorComment, { text: "Rewritten" })).status(),
    ).toBe(200);
    // Editing changes what a comment says, never who said it.
    expect(
      (
        await collaborator.update(scene.collaboratorComment, {
          text: "Said by the owner",
          authorId: scene.owner.uid,
        })
      ).status(),
    ).toBe(403);
    expect(await readDocument(request, scene.collaboratorComment)).toMatchObject({
      text: "Rewritten",
      authorId: scene.collaborator.uid,
    });

    // A comment can't be posted under someone else's name.
    const comment = { text: "Posted", createdAt: now, updatedAt: now };
    expect(
      (
        await collaborator.set(`${scene.task}/comments/as-the-owner`, {
          ...comment,
          authorId: scene.owner.uid,
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await collaborator.set(`${scene.task}/comments/as-themselves`, {
          ...comment,
          authorId: scene.collaborator.uid,
        })
      ).status(),
    ).toBe(200);

    // The board's owner keeps the board tidy, whoever wrote the comment.
    expect((await owner.delete(scene.collaboratorComment)).status()).toBe(200);
  });

  test("keeps each history entry in the name of whoever did it, as it was first written", async ({
    request,
    scene,
  }) => {
    const collaborator = firestoreAs(request, scene.collaborator.idToken);
    const owner = firestoreAs(request, scene.owner.idToken);
    // As the app records a change: stamped with the server's time, in the same write.
    const record = (userId: string) =>
      collaborator.setWithServerTime(
        `${scene.task}/history/e2e-${randomUUID()}`,
        { action: "field_changed", field: "title", userId },
        ["createdAt"],
      );

    expect((await record(scene.owner.uid)).status()).toBe(403);
    expect((await record(scene.collaborator.uid)).status()).toBe(200);

    // History is only ever added to: not even the board's owner rewrites or removes it.
    expect((await owner.update(scene.history, { userId: scene.collaborator.uid })).status()).toBe(
      403,
    );
    expect((await owner.delete(scene.history)).status()).toBe(403);
    expect(await readDocument(request, scene.history)).toMatchObject({ userId: scene.owner.uid });
  });

  test("shuts a collaborator out once they are taken off the board", async ({ request, scene }) => {
    const collaborator = firestoreAs(request, scene.collaborator.idToken);
    expect((await collaborator.get(scene.task)).status()).toBe(200);

    expect(
      (
        await firestoreAs(request, scene.owner.idToken).update(scene.board, { collaborators: [] })
      ).status(),
    ).toBe(200);

    expect((await collaborator.get(scene.board)).status()).toBe(403);
    expect((await collaborator.get(scene.task)).status()).toBe(403);
    expect((await collaborator.update(scene.task, { title: "Too late" })).status()).toBe(403);
  });

  test("keeps the board's owner its owner", async ({ request, scene }) => {
    const collaborator = firestoreAs(request, scene.collaborator.idToken);
    // The collaborator may change the board itself, which is what reaches the rule in question.
    expect((await collaborator.update(scene.board, { title: "Renamed together" })).status()).toBe(
      200,
    );

    expect(
      (await collaborator.update(scene.board, { ownerId: scene.collaborator.uid })).status(),
    ).toBe(403);
    expect(await readDocument(request, scene.board)).toMatchObject({ ownerId: scene.owner.uid });
    expect((await firestoreAs(request, scene.owner.idToken).get(scene.board)).status()).toBe(200);
  });
});
