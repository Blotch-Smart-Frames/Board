/**
 * Security boundaries around the records only the Cloud Functions keep: the OAuth records behind
 * every AI app connection, door displays' keys and registrations, and the office's Google
 * connection. The rules have no entry for any of them, so no one signed in reaches them, not even
 * the person or office they are about.
 *
 * Most of the records here are real ones, made the way the app makes them, so a rule that let
 * someone read their own connection, say, would show up as a token they could copy. Each refusal
 * is paired with the admin reading the same record, which shows it is there to be refused.
 */
import { createHash, randomUUID } from "node:crypto";

import { type APIRequestContext } from "@playwright/test";

import { type TestUser } from "../emulator/accounts";
import { fetchDisplay, newBlotchFrame } from "../emulator/blotch-frame";
import { firestoreAs, queryDocuments, readDocument, seedDocuments } from "../emulator/firestore";
import { createDisplayKey, seedOffice } from "../emulator/seed-office";
import { expect, test } from "../fixtures/test-fixtures";
import {
  connectApp,
  decide,
  newPkce,
  registerClient,
  startAuthorization,
} from "../mcp/oauth-client";

/**
 * The SHA-256 the functions key a secret's record by, so the record can be found from the secret
 * but never the other way round.
 */
const hashed = (secret: string) => createHash("sha256").update(secret).digest("hex");

/**
 * Expects every one of `people` to be refused reading each record, listing each record's
 * collection, and writing a record of their own beside it, while the admin can read each record.
 */
async function expectServerOnly(
  request: APIRequestContext,
  people: readonly TestUser[],
  paths: readonly string[],
): Promise<void> {
  for (const path of paths) {
    expect(await readDocument(request, path), `admin: ${path}`).toBeDefined();
  }
  for (const person of people) {
    const session = firestoreAs(request, person.idToken);
    for (const path of paths) {
      const collection = path.slice(0, path.lastIndexOf("/"));
      expect((await session.get(path)).status(), `${person.name}: ${path}`).toBe(403);
      expect((await session.list(collection)).status(), `${person.name}: ${collection}`).toBe(403);
      expect(
        (await session.set(`${collection}/forged-${randomUUID()}`, { uid: person.uid })).status(),
        `${person.name}: ${collection}`,
      ).toBe(403);
      expect((await session.delete(path)).status(), `${person.name}: ${path}`).toBe(403);
    }
  }
}

test.describe("Security - Server-only records", () => {
  test("keeps the records of an app connection from everyone, the person who made it included", async ({
    request,
    testUser,
    intruder,
  }) => {
    const { client, tokens } = await connectApp(request, testUser);
    const grants = await queryDocuments(request, "oauthGrants", [
      { fieldPath: "uid", op: "EQUAL", value: testUser.uid },
      { fieldPath: "clientId", op: "EQUAL", value: client.clientId },
    ]);
    // A request waiting on the consent page, and a code waiting to be traded, are records too.
    const waiting = await registerClient(request);
    const requestId = await startAuthorization(request, waiting, newPkce());
    const second = await registerClient(request);
    const code =
      (
        await decide(request, testUser, await startAuthorization(request, second, newPkce()), true)
      ).searchParams.get("code") ?? "";

    await expectServerOnly(
      request,
      [testUser, intruder],
      [
        `oauthClients/${client.clientId}`,
        `oauthGrants/${grants[0]?.id}`,
        `oauthTokens/${hashed(tokens.access_token)}`,
        `oauthTokens/${hashed(tokens.refresh_token)}`,
        `oauthConnectRequests/${hashed(requestId)}`,
        `oauthCodes/${hashed(code)}`,
      ],
    );
  });

  test("keeps a room's display keys and door displays from everyone, its owner included", async ({
    request,
    testUser,
    intruder,
  }) => {
    const { officeId, rooms } = await seedOffice(request, testUser.uid);
    const room = { officeId, roomId: rooms[0]?.roomId as string };
    const { key } = await createDisplayKey(request, testUser, room);
    expect((await fetchDisplay(request, key, newBlotchFrame())).status()).toBe(200);
    const hooks = await queryDocuments(request, "frameHooks", [
      { fieldPath: "officeId", op: "EQUAL", value: officeId },
    ]);
    expect(hooks).toHaveLength(1);

    await expectServerOnly(
      request,
      [testUser, intruder],
      [`roomKeys/${hashed(key)}`, `frameHooks/${hooks[0]?.id}`],
    );

    // A key written straight into the collection would be one Board never issued.
    const forgedKey = `bdk_${randomUUID().replaceAll("-", "")}`;
    expect(
      (
        await firestoreAs(request, testUser.idToken).set(`roomKeys/${hashed(forgedKey)}`, {
          officeId,
          roomId: room.roomId,
        })
      ).status(),
    ).toBe(403);
    expect((await fetchDisplay(request, forgedKey)).status()).toBe(401);
  });

  test("keeps an office's Google connection and calendar syncs from everyone, its owner included", async ({
    request,
    testUser,
    intruder,
    leftovers,
  }) => {
    const { officeId } = await seedOffice(request, testUser.uid);
    const now = new Date();
    const records = {
      [`googleConnections/${officeId}`]: {
        officeId,
        email: "rooms@example.com",
        refreshToken: "e2e-google-refresh-token",
        createdAt: now,
      },
      [`googleOAuthStates/${randomUUID()}`]: { officeId, uid: testUser.uid, createdAt: now },
      [`calendarSync/${randomUUID()}`]: {
        officeId,
        roomId: "room",
        syncToken: "e2e",
        createdAt: now,
      },
      [`calendarChannels/${randomUUID()}`]: {
        officeId,
        token: "e2e-channel-token",
        createdAt: now,
      },
      [`rateLimits/${randomUUID()}`]: { count: 1, windowStart: now },
    };
    leftovers.push(...Object.keys(records));
    await seedDocuments(request, records);

    await expectServerOnly(request, [testUser, intruder], Object.keys(records));
  });
});
