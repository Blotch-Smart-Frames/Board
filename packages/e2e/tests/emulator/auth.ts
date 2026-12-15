/**
 * Google accounts in the Auth emulator. Board signs in with Google alone, so every account the
 * suite makes is a Google one, made the way the emulator's own sign-in popup makes one.
 */
import { type APIRequestContext } from "@playwright/test";

import { API_KEY, AUTH_EMULATOR_HOST } from "./constants";
import { assertOk } from "./firestore";

const IDENTITY_TOOLKIT = `http://${AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1`;

/**
 * What Google says about a person in the ID token it hands the app: who they are to Google
 * (`sub`, which never changes), their address and their name.
 */
export type GoogleProfile = {
  readonly sub: string;
  readonly email: string;
  readonly name: string;
};

/**
 * Signs in with Google over the Auth emulator's REST API, creating the account the first time a
 * profile is seen, and resolves to its UID and a fresh ID token.
 *
 * The emulator takes Google's side of the exchange: it accepts the profile as the ID token's
 * claims, unsigned, which is how its own sign-in popup signs people in. The same profile signs in
 * to the same account every time, so this is also how a test gets a new token for an account it
 * already has. A token records the account as it was when issued, and expires, so a test that
 * outlives one signs in again.
 */
export async function signInWithIdp(
  request: APIRequestContext,
  { sub, email, name }: GoogleProfile,
): Promise<{ readonly uid: string; readonly idToken: string }> {
  const claims = { sub, email, name, email_verified: true };
  const response = await request.post(`${IDENTITY_TOOLKIT}/accounts:signInWithIdp?key=${API_KEY}`, {
    data: {
      requestUri: "http://localhost",
      postBody: new URLSearchParams({
        providerId: "google.com",
        id_token: JSON.stringify(claims),
      }).toString(),
      returnSecureToken: true,
    },
  });
  await assertOk(response, `sign in with Google as ${email}`);

  const { localId, idToken } = (await response.json()) as {
    localId: string;
    idToken: string;
  };
  return { uid: localId, idToken };
}
