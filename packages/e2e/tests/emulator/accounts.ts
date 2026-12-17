/**
 * Accounts for the suite to act as, each a person no other test run shares.
 */
import { randomUUID } from "node:crypto";

import { type APIRequestContext } from "@playwright/test";

import { type GoogleProfile, signInWithIdp } from "./auth";
import { seedDocuments } from "./firestore";
import { organizationDocuments } from "./seed-organization";

/**
 * Someone the suite signs in as, with a token that already reflects their account.
 */
export type TestUser = GoogleProfile & {
  readonly uid: string;
  /**
   * The account's ID token, for calling Firestore, Storage and the Cloud Functions as this person.
   */
  readonly idToken: string;
};

/**
 * Creates a Google account with the profile Board keeps for everyone who has signed in, ready to
 * sign in as.
 *
 * Board writes that profile the first time someone signs in, and finds people by its address when
 * a board is shared or an office member is invited, so an account a test only shares with, and
 * never signs in as, still needs one. It is written here as the app writes it, so every account
 * can be found from the moment it exists. So is the organization of their own the app makes at a
 * first sign-in, at their uid and named for them, so they always have one to work in.
 *
 * Use one when a test needs a person of its own. Most tests take the shared accounts the fixtures
 * hold instead, one set per worker, which costs nothing per test.
 *
 * @param label - Leads the generated address, so an account is recognizable in the emulator UI
 *   and in the sign-in popup while a failing test is debugged.
 */
export async function createTestUser(
  request: APIRequestContext,
  {
    label = "user",
    displayName = "Test User",
  }: { readonly label?: string; readonly displayName?: string } = {},
): Promise<TestUser> {
  const id = randomUUID();
  const profile: GoogleProfile = {
    sub: `e2e-${id}`,
    email: `${label}-${id}@example.com`,
    name: displayName,
  };
  const { uid, idToken } = await signInWithIdp(request, profile);
  await seedDocuments(request, {
    [`users/${uid}`]: {
      email: profile.email,
      displayName,
      photoURL: null,
      updatedAt: new Date(),
    },
    ...organizationDocuments(uid, uid, { name: `${displayName.split(" ")[0]}'s organization` }),
  });
  return { ...profile, uid, idToken };
}

/**
 * The same person with a token issued now. Tokens expire, and a worker can outlive the one its
 * accounts were made with.
 */
export async function withFreshToken(
  request: APIRequestContext,
  account: TestUser,
): Promise<TestUser> {
  const { idToken } = await signInWithIdp(request, account);
  return { ...account, idToken };
}
