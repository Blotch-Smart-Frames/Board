/**
 * Security boundaries the Cloud Functions hold: the callables that book rooms, run door displays
 * and move tasks between boards act only for people the office or both boards let do so, and for
 * nobody signed out, and the one that finds a person by their address tells only someone signed in,
 * and only who it is.
 *
 * These are the writes the rules leave to the functions, so the functions' own checks are all that
 * stands between someone and another person's office. Each refusal is paired with someone allowed
 * making the same call successfully, so a check cannot pass just because the request was
 * malformed.
 */
import { type APIRequestContext, type APIResponse } from "@playwright/test";

import { type TestUser } from "../emulator/accounts";
import { fetchDisplay } from "../emulator/blotch-frame";
import { listDocumentIds, queryDocuments, readDocument } from "../emulator/firestore";
import { callableErrorStatus, callFunction } from "../emulator/functions";
import { seedBoard } from "../emulator/seed-board";
import { bookRoom, createDisplayKey, getDoorLink } from "../emulator/seed-office";
import { expect } from "../fixtures/test-fixtures";
import { HOUR, type OfficeScene, test } from "./office-scene";

/**
 * Expects a callable to have refused with `status`, such as `PERMISSION_DENIED`.
 */
async function expectRefused(response: APIResponse, status: string, who: string): Promise<void> {
  expect(response.ok(), `${who}: ${await response.text()}`).toBe(false);
  expect(await callableErrorStatus(response), who).toBe(status);
}

/**
 * Asks to book the scene's room for an hour from `start`, as `person`, or signed out.
 */
function book(
  request: APIRequestContext,
  scene: OfficeScene,
  start: number,
  person?: TestUser,
): Promise<APIResponse> {
  return callFunction(
    request,
    "roomsBooking",
    {
      action: "create",
      officeId: scene.officeId,
      roomId: scene.roomId,
      title: "Booked by",
      start,
      end: start + HOUR,
    },
    person?.idToken,
  );
}

test.describe("Security - Booking rooms", () => {
  test("books a room only for someone signed in who is in the office", async ({
    request,
    scene,
  }) => {
    const start = Date.now() + 3 * HOUR;

    await expectRefused(await book(request, scene, start), "UNAUTHENTICATED", "signed out");
    await expectRefused(await book(request, scene, start, scene.outsider), "NOT_FOUND", "outsider");
    const outsiders = await queryDocuments(
      request,
      "bookings",
      [{ fieldPath: "createdBy", op: "EQUAL", value: scene.outsider.uid }],
      { parent: scene.office },
    );
    expect(outsiders).toEqual([]);

    const booked = await book(request, scene, start, scene.member);
    expect(booked.status(), await booked.text()).toBe(200);
  });

  test("lets only the person who booked, or someone running the office, cancel it", async ({
    request,
    scene,
  }) => {
    const ownersBooking = await bookRoom(request, scene.owner, scene, {
      title: "Owner's meeting",
      start: Date.now() + 3 * HOUR,
      end: Date.now() + 4 * HOUR,
    });
    const cancel = (bookingId: string, person: TestUser) =>
      callFunction(
        request,
        "roomsBooking",
        { action: "cancel", officeId: scene.officeId, bookingId },
        person.idToken,
      );

    await expectRefused(await cancel(ownersBooking, scene.member), "PERMISSION_DENIED", "member");
    // Room managers set up rooms; they don't moderate other people's bookings.
    await expectRefused(
      await cancel(ownersBooking, scene.roomManager),
      "PERMISSION_DENIED",
      "room manager",
    );
    await expectRefused(await cancel(ownersBooking, scene.outsider), "NOT_FOUND", "outsider");
    expect(await readDocument(request, `${scene.office}/bookings/${ownersBooking}`)).toMatchObject({
      status: "confirmed",
    });

    expect((await cancel(scene.bookingId, scene.member)).status()).toBe(200);
    expect((await cancel(ownersBooking, scene.admin)).status()).toBe(200);
    expect(await readDocument(request, `${scene.office}/bookings/${ownersBooking}`)).toMatchObject({
      status: "cancelled",
    });
  });
});

test.describe("Security - Door displays", () => {
  test("makes display keys only for admins and room managers", async ({ request, scene }) => {
    const createKey = (person?: TestUser) =>
      callFunction(
        request,
        "roomsAdmin",
        {
          action: "createDisplayKey",
          officeId: scene.officeId,
          roomId: scene.roomId,
          label: "Made by",
        },
        person?.idToken,
      );

    await expectRefused(await createKey(), "UNAUTHENTICATED", "signed out");
    await expectRefused(await createKey(scene.outsider), "NOT_FOUND", "outsider");
    await expectRefused(await createKey(scene.member), "PERMISSION_DENIED", "member");

    for (const person of [scene.roomManager, scene.admin]) {
      const made = await createKey(person);
      expect(made.status(), `${person.name}: ${await made.text()}`).toBe(200);
      const { result } = (await made.json()) as { result: { key: string } };
      expect(result.key).toMatch(/^bdk_/);
    }
    const room = await readDocument<{ displayKeys?: unknown[] }>(request, scene.room);
    expect(room?.displayKeys).toHaveLength(2);
  });

  test("keeps a room's door link and keys out of a plain member's hands", async ({
    request,
    scene,
  }) => {
    const { key, keyId } = await createDisplayKey(request, scene.admin, scene);
    const doorLink = await getDoorLink(request, scene.admin, scene);
    const roomsAdmin = (action: Record<string, unknown>, person: TestUser) =>
      callFunction(
        request,
        "roomsAdmin",
        { officeId: scene.officeId, roomId: scene.roomId, ...action },
        person.idToken,
      );

    for (const [person, status] of [
      [scene.member, "PERMISSION_DENIED"],
      [scene.outsider, "NOT_FOUND"],
    ] as const) {
      await expectRefused(await roomsAdmin({ action: "getDoorLink" }, person), status, person.name);
      await expectRefused(
        await roomsAdmin({ action: "revokeDisplayKey", keyId }, person),
        status,
        person.name,
      );
      await expectRefused(
        await roomsAdmin({ action: "rotateDoorLinks" }, person),
        status,
        person.name,
      );
    }

    // Nothing they asked for happened: the key still reads the room, and the link is unchanged.
    expect((await fetchDisplay(request, key)).status()).toBe(200);
    expect(await getDoorLink(request, scene.roomManager, scene)).toBe(doorLink);
  });

  test("leaves the office's Google account to the people running the office", async ({
    request,
    scene,
  }) => {
    const disconnect = (person: TestUser) =>
      callFunction(
        request,
        "roomsAdmin",
        { action: "disconnectGoogle", officeId: scene.officeId },
        person.idToken,
      );

    await expectRefused(await disconnect(scene.roomManager), "PERMISSION_DENIED", "room manager");
    await expectRefused(await disconnect(scene.member), "PERMISSION_DENIED", "member");
    await expectRefused(await disconnect(scene.outsider), "NOT_FOUND", "outsider");

    const disconnected = await disconnect(scene.admin);
    expect(disconnected.status(), await disconnected.text()).toBe(200);
  });
});

test.describe("Security - Moving tasks between boards", () => {
  test("moves a task only between boards the person is on", async ({
    request,
    testUser,
    intruder,
  }) => {
    const source = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Stays put" }, { title: "Moves" }] }],
    });
    const ownTarget = await seedBoard(request, testUser.uid, { lists: [{ title: "Inbox" }] });
    const theirs = await seedBoard(request, intruder.uid, { lists: [{ title: "Loot" }] });
    const [stays, moves] = source.lists[0]?.tasks ?? [];
    const migrate = (
      person: TestUser,
      taskId: string | undefined,
      target: typeof ownTarget,
    ): Promise<APIResponse> =>
      callFunction(
        request,
        "migrateTask",
        {
          sourceBoardId: source.boardId,
          taskId,
          targetBoardId: target.boardId,
          targetListId: target.lists[0]?.id,
        },
        person.idToken,
      );

    // Taking someone's task onto your own board.
    await expectRefused(
      await migrate(intruder, stays?.id, theirs),
      "PERMISSION_DENIED",
      "intruder",
    );
    // Sending your task onto a board of someone who never shared it with you.
    await expectRefused(await migrate(testUser, stays?.id, theirs), "PERMISSION_DENIED", "owner");
    expect(
      await readDocument(request, `boards/${source.boardId}/tasks/${stays?.id}`),
    ).toMatchObject({ title: "Stays put" });
    expect(await listDocumentIds(request, `boards/${theirs.boardId}/tasks`)).toEqual([]);

    const moved = await migrate(testUser, moves?.id, ownTarget);
    expect(moved.status(), await moved.text()).toBe(200);
    expect(
      await readDocument(request, `boards/${source.boardId}/tasks/${moves?.id}`),
    ).toBeUndefined();
  });
});

test.describe("Security - Finding people by address", () => {
  test("finds a person only for someone signed in, and hands back only who they are", async ({
    request,
    testUser,
    intruder,
  }) => {
    await expectRefused(
      await callFunction(request, "findUserByEmail", { email: testUser.email }),
      "UNAUTHENTICATED",
      "signed out",
    );

    // Sharing a board or inviting someone to an office needs the person's id, and nothing more:
    // not their name, photo or anything else their profile holds.
    const found = await callFunction(
      request,
      "findUserByEmail",
      { email: testUser.email.toUpperCase() },
      intruder.idToken,
    );
    expect(found.status(), await found.text()).toBe(200);
    expect(await found.json()).toEqual({ result: { id: testUser.uid } });
  });
});
