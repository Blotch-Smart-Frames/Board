/**
 * Returns accounts to a clean slate between tests.
 *
 * Tests run on several workers at once against one emulator, each worker with accounts of its own,
 * so a clean-up is scoped to the accounts it is given rather than to a whole collection: a wipe of
 * a collection would pull boards and offices out from under the tests the other workers are in the
 * middle of.
 */
import { type APIRequestContext } from "@playwright/test";

import {
  deleteDocumentTree,
  listDocumentIds,
  queryDocuments,
  readDocument,
  seedDocuments,
} from "./firestore";
import { organizationDocuments } from "./seed-organization";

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
 * Deletes every office in the given accounts' own organizations, with its rooms and bookings. A
 * test that puts an office in another organization lists it among its leftovers.
 */
export async function clearOfficesOf(
  request: APIRequestContext,
  userIds: readonly string[],
): Promise<void> {
  // A test account's own organization has its UID for an id.
  const offices = await queryDocuments(request, "offices", [
    { fieldPath: "orgId", op: "IN", value: userIds },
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
 * Leaves each account in its own organization alone, as it was made: out of every other
 * organization, and with every other organization it owns deleted.
 *
 * Its own organization is set back rather than deleted. Deleting it would start the function that
 * cleans up after a deleted organization, which could still be running when the next test puts
 * the account's boards in it.
 */
export async function clearOrganizationsOf(
  request: APIRequestContext,
  userIds: readonly string[],
): Promise<void> {
  const [memberships, owned] = await Promise.all([
    queryDocuments(request, "members", [{ fieldPath: "uid", op: "IN", value: userIds }], {
      group: true,
    }),
    queryDocuments(request, "organizations", [{ fieldPath: "ownerId", op: "IN", value: userIds }]),
  ]);
  const own = new Set(userIds.map((uid) => `organizations/${uid}`));
  const others = owned.map(({ path }) => path).filter((path) => !own.has(path));
  const orgOf = (path: string) => path.split("/").slice(0, 2).join("/");

  await Promise.all([
    ...others.map((path) => deleteDocumentTree(request, path)),
    // Their places in other people's organizations.
    ...memberships
      .filter(({ path }) => !own.has(orgOf(path)) && !others.includes(orgOf(path)))
      .map(({ path }) => deleteDocumentTree(request, path)),
    // Everyone and everything added to their own.
    ...userIds.flatMap((uid) =>
      ["members", "roles", "invites"].map(async (collection) => {
        const ids = await listDocumentIds(request, `organizations/${uid}/${collection}`);
        await Promise.all(
          ids
            .filter((id) => !(collection === "members" && id === uid))
            .map((id) => deleteDocumentTree(request, `organizations/${uid}/${collection}/${id}`)),
        );
      }),
    ),
  ]);

  const names = await Promise.all(
    userIds.map(async (uid) => {
      const profile = await readDocument<{ displayName?: string }>(request, `users/${uid}`);
      return `${(profile?.displayName ?? "My").split(" ")[0]}'s organization`;
    }),
  );
  await seedDocuments(
    request,
    Object.assign(
      {},
      ...userIds.map((uid, i) => organizationDocuments(uid, uid, { name: names[i] })),
    ),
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
    clearOrganizationsOf(request, userIds),
  ]);
}
