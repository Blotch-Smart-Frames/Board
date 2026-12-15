/**
 * Returns accounts to a clean slate between tests.
 *
 * Tests run on several workers at once against one emulator, each worker with accounts of its own,
 * so a clean-up is scoped to the accounts it is given rather than to a whole collection: a wipe of
 * a collection would pull boards and offices out from under the tests the other workers are in the
 * middle of.
 */
import { type APIRequestContext } from "@playwright/test";

import { deleteDocumentTree, listDocumentIds, queryDocuments } from "./firestore";

/**
 * Deletes every board the given accounts own or are collaborators on, with everything beneath
 * each, so a test that reads an account's board list whole starts it from empty.
 */
export async function clearBoardsOf(
  request: APIRequestContext,
  userIds: readonly string[],
): Promise<void> {
  const [owned, shared] = await Promise.all([
    queryDocuments(request, "boards", [{ fieldPath: "ownerId", op: "IN", value: userIds }]),
    queryDocuments(request, "boards", [
      { fieldPath: "collaborators", op: "ARRAY_CONTAINS_ANY", value: userIds },
    ]),
  ]);
  // A board one account shares with another is found under each, and is deleted once.
  const paths = new Set([...owned, ...shared].map(({ path }) => path));
  await Promise.all([...paths].map((path) => deleteDocumentTree(request, path)));
}

/**
 * Deletes every office the given accounts belong to, with its rooms and bookings. An office's
 * owner is always among its members, so this takes the offices they own as well.
 */
export async function clearOfficesOf(
  request: APIRequestContext,
  userIds: readonly string[],
): Promise<void> {
  const offices = await queryDocuments(request, "offices", [
    { fieldPath: "memberIds", op: "ARRAY_CONTAINS_ANY", value: userIds },
  ]);
  await Promise.all(offices.map(({ path }) => deleteDocumentTree(request, path)));
}

/**
 * Forgets what the given accounts chose about how Board looks to them, such as the order of their
 * boards, which the app keeps beside each account's profile.
 */
export async function clearPreferencesOf(
  request: APIRequestContext,
  userIds: readonly string[],
): Promise<void> {
  await Promise.all(
    userIds.map(async (uid) => {
      const ids = await listDocumentIds(request, `users/${uid}/preferences`);
      await Promise.all(
        ids.map((id) => deleteDocumentTree(request, `users/${uid}/preferences/${id}`)),
      );
    }),
  );
}

/**
 * Everything above, for accounts that should start a test with nothing of their own.
 */
export async function clearAccounts(
  request: APIRequestContext,
  userIds: readonly string[],
): Promise<void> {
  await Promise.all([
    clearBoardsOf(request, userIds),
    clearOfficesOf(request, userIds),
    clearPreferencesOf(request, userIds),
  ]);
}
