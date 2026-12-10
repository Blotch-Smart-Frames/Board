import { createHash, randomBytes } from "node:crypto";
import { logger } from "firebase-functions/v2";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import {
  canManageOffice,
  type GoogleCalendarOption,
  type GoogleConnectOutcome,
  type OfficeGoogleConnection,
} from "@blotch/model";
import { hashSecret } from "../oauth/store";
import { RoomsError } from "../rooms/errors";
import { officeRef, type OfficeDoc, type RoomDoc } from "../rooms/room-data";
import { createCalendarClient, GoogleApiError } from "./calendar-client";
import type { GoogleOAuthConfig } from "./config";
import { decryptToken, encryptToken } from "./token-crypto";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const GOOGLE_CALLBACK_PATH = "/api/google/oauth/callback";

/** `googleConnections/{officeId}`: an office's Google account. Only the functions reach it. */
export const GOOGLE_CONNECTIONS = "googleConnections";
/** `googleOAuthStates/{sha256(state)}`: a sign-in in progress. Deleted by TTL on `expiresAt`. */
export const GOOGLE_OAUTH_STATES = "googleOAuthStates";

/** How long an admin has to finish signing in to Google. */
export const OAUTH_STATE_TTL_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

/** Scopes rooms can't work without. Google lets people turn any of them off. */
export const REQUIRED_GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.freebusy",
];
const GOOGLE_SCOPES = ["openid", "email", ...REQUIRED_GOOGLE_SCOPES];
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

export type GoogleDeps = {
  db: Firestore;
  fetch: typeof fetch;
  now: () => number;
  config: GoogleOAuthConfig;
};

type OAuthStateDoc = {
  officeId: string;
  uid: string;
  /** The PKCE code verifier. */
  verifier: string;
  expiresAt: Timestamp;
};

export type GoogleConnectionDoc = {
  officeId: string;
  email: string;
  /** Encrypted with ROOMS_TOKEN_KEY, bound to this document (see token-crypto.ts). */
  refreshToken: string;
  scopes: string[];
  connectedBy: string;
  connectedAt: Timestamp;
  updatedAt: Timestamp;
};

type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
};

/** Google refused a refresh token: it was revoked, expired, or the password changed. */
class InvalidGrantError extends Error {}

const connectionRef = (db: Firestore, officeId: string) =>
  db.collection(GOOGLE_CONNECTIONS).doc(officeId);
const tokenContext = (officeId: string) => `${GOOGLE_CONNECTIONS}/${officeId}`;
export const googleRedirectUri = (appUrl: string) => `${appUrl}${GOOGLE_CALLBACK_PATH}`;

function requireConfigured(config: GoogleOAuthConfig): void {
  if (!config.clientId) {
    throw new RoomsError("failed-precondition", "Google Calendar isn't set up for this Board.");
  }
}

/**
 * Starts connecting a Google account to an office: records the sign-in, and
 * returns the Google page to send the admin to. The state carries the office
 * id in the clear, so even an expired sign-in returns to the right office.
 */
export async function startGoogleConnect(
  deps: GoogleDeps,
  { officeId, uid }: { officeId: string; uid: string },
): Promise<string> {
  requireConfigured(deps.config);
  const state = `${officeId}.${randomBytes(32).toString("base64url")}`;
  const verifier = randomBytes(48).toString("base64url");
  await deps.db
    .collection(GOOGLE_OAUTH_STATES)
    .doc(hashSecret(state))
    .set({
      officeId,
      uid,
      verifier,
      expiresAt: Timestamp.fromMillis(deps.now() + OAUTH_STATE_TTL_MS),
    } satisfies OAuthStateDoc);

  const url = new URL(GOOGLE_AUTH_URL);
  url.search = new URLSearchParams({
    client_id: deps.config.clientId,
    redirect_uri: googleRedirectUri(deps.config.appUrl),
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    // A refresh token, every time, so reconnecting always replaces a dead one.
    access_type: "offline",
    prompt: "consent",
  }).toString();
  return url.toString();
}

async function tokenRequest(deps: GoogleDeps, params: Record<string, string>): Promise<TokenResponse> {
  const response = await deps.fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: deps.config.clientId,
      client_secret: deps.config.clientSecret,
      ...params,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = (await response.json().catch(() => ({}))) as TokenResponse & { error?: string };
  if (response.ok) return body;
  if (body.error === "invalid_grant") throw new InvalidGrantError("Google refused the grant.");
  throw new Error(`Google token request failed (${response.status} ${body.error ?? ""}).`);
}

/**
 * The account's email from the ID token. The token came straight from
 * Google's token endpoint over TLS, which OpenID Connect accepts in place of
 * checking its signature; its audience and issuer are still checked.
 */
function emailFromIdToken(idToken: string | undefined, clientId: string): string | null {
  try {
    const claims = JSON.parse(Buffer.from(idToken!.split(".")[1]!, "base64url").toString()) as {
      aud?: string | string[];
      iss?: string;
      email?: string;
      email_verified?: boolean;
    };
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audience.includes(clientId) || !GOOGLE_ISSUERS.includes(claims.iss ?? "")) return null;
    if (typeof claims.email !== "string" || claims.email_verified === false) return null;
    return claims.email.toLowerCase();
  } catch {
    return null;
  }
}

/** What revoking a stored connection needs: no OAuth client, only the key its token is sealed with. */
export type RevokeDeps = Pick<GoogleDeps, "db" | "fetch"> & { tokenKey: string };

async function revoke(fetchFn: typeof fetch, token: string): Promise<void> {
  try {
    const response = await fetchFn(GOOGLE_REVOKE_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) logger.warn("Google didn't revoke a token", { status: response.status });
  } catch (error) {
    logger.warn("Couldn't revoke a Google token", { error });
  }
}

/**
 * Whether an office is connected to the Google account `email`. Revoking any
 * of the account's tokens revokes its whole grant to Board, which would
 * disconnect that office too.
 */
async function accountInUse(db: Firestore, email: string): Promise<boolean> {
  const sharing = await db.collection(GOOGLE_CONNECTIONS).where("email", "==", email).limit(1).get();
  return !sharing.empty;
}

/**
 * Revokes a connection's access, unless another office is connected to the
 * same Google account. Runs once the connection is already gone or replaced,
 * so it only logs what goes wrong: revoking is a courtesy to the account,
 * since Board no longer holds the token.
 */
async function revokeUnlessShared(deps: RevokeDeps, connection: GoogleConnectionDoc): Promise<void> {
  try {
    if (await accountInUse(deps.db, connection.email)) return;
  } catch (error) {
    logger.warn("Couldn't check whether a Google account is still in use", { officeId: connection.officeId, error });
    return;
  }
  let token: string;
  try {
    token = decryptToken(connection.refreshToken, deps.tokenKey, tokenContext(connection.officeId));
  } catch (error) {
    logger.warn("Couldn't decrypt a Google token to revoke it", { officeId: connection.officeId, error });
    return;
  }
  await revoke(deps.fetch, token);
}

/** Where Google sent the admin back to, and how the sign-in went. */
export type GoogleConnectReturn = { officeId: string | null; outcome: GoogleConnectOutcome };

const STATE_PATTERN = /^([\w-]{1,128})\.[\w-]{43}$/;

/**
 * Finishes connecting a Google account, from the query Google returned to
 * the callback with. Each state works once, for ten minutes, and only for
 * someone who is still an admin of the office.
 */
export async function completeGoogleConnect(
  deps: GoogleDeps,
  params: URLSearchParams,
): Promise<GoogleConnectReturn> {
  const state = params.get("state") ?? "";
  const officeId = STATE_PATTERN.exec(state)?.[1] ?? null;
  if (!officeId) return { officeId: null, outcome: "error" };

  const stateRef = deps.db.collection(GOOGLE_OAUTH_STATES).doc(hashSecret(state));
  const stored = await deps.db.runTransaction(async (tx) => {
    const snap = await tx.get(stateRef);
    if (!snap.exists) return null;
    tx.delete(stateRef);
    return snap.data() as OAuthStateDoc;
  });
  const now = deps.now();
  // The document is keyed by a hash of the whole state, office id included.
  if (!stored || stored.expiresAt.toMillis() <= now) {
    return { officeId, outcome: "expired" };
  }
  const code = params.get("code");
  if (!code) return { officeId, outcome: params.get("error") === "access_denied" ? "denied" : "error" };

  const office = (await officeRef(deps.db, officeId).get()).data() as OfficeDoc | undefined;
  if (!office || !canManageOffice(office, stored.uid)) return { officeId, outcome: "forbidden" };

  let tokens: TokenResponse;
  try {
    tokens = await tokenRequest(deps, {
      grant_type: "authorization_code",
      code,
      code_verifier: stored.verifier,
      redirect_uri: googleRedirectUri(deps.config.appUrl),
    });
  } catch (error) {
    logger.error("Couldn't exchange a Google sign-in code", { officeId, error });
    return { officeId, outcome: "error" };
  }
  const scopes = (tokens.scope ?? "").split(" ").filter(Boolean);
  const email = emailFromIdToken(tokens.id_token, deps.config.clientId);
  if (!tokens.refresh_token || !email || REQUIRED_GOOGLE_SCOPES.some((scope) => !scopes.includes(scope))) {
    // Not kept, so given back, unless an office uses the account: this one connecting it again
    // without a scope, say. Without an email there's no telling, so it's left alone.
    if (email && !(await accountInUse(deps.db, email))) {
      await revoke(deps.fetch, tokens.refresh_token ?? tokens.access_token);
    }
    const outcome = tokens.refresh_token && email ? "scopes" : "error";
    logger.warn("Google connection not kept", { officeId, outcome });
    return { officeId, outcome };
  }

  const at = Timestamp.fromMillis(now);
  const ref = connectionRef(deps.db, officeId);
  const connection: GoogleConnectionDoc = {
    officeId,
    email,
    refreshToken: encryptToken(tokens.refresh_token, deps.config.tokenKey, tokenContext(officeId)),
    scopes,
    connectedBy: stored.uid,
    connectedAt: at,
    updatedAt: at,
  };
  // Read with the write, so of two sign-ins finishing together, the second
  // sees (and gives back) the account the first connected.
  const previous = await deps.db.runTransaction(async (tx) => {
    const replaced = (await tx.get(ref)).data() as GoogleConnectionDoc | undefined;
    tx.set(ref, connection);
    tx.update(officeRef(deps.db, officeId), {
      google: { email, status: "connected", connectedBy: stored.uid, connectedAt: at } satisfies OfficeGoogleConnection,
    });
    return replaced;
  });
  // Connecting the same account again reuses its grant, so only another account's is revoked.
  if (previous && previous.email !== email) {
    await revokeUnlessShared({ ...deps, tokenKey: deps.config.tokenKey }, previous);
  }
  logger.info("Google account connected", { officeId });
  return { officeId, outcome: "connected" };
}

/**
 * Marks the office as needing to connect again, unless its connection has
 * changed since `connection` was read: a refusal of an account that's since
 * been replaced or disconnected says nothing about what's there now.
 */
async function markReauthRequired(db: Firestore, officeId: string, connection: GoogleConnectionDoc): Promise<void> {
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(connectionRef(db, officeId))).data() as GoogleConnectionDoc | undefined;
    if (current?.refreshToken !== connection.refreshToken) return;
    tx.update(officeRef(db, officeId), { "google.status": "reauth_required" });
  });
}

/** A fresh access token for the office's Google account, and the connection it came from. */
async function refreshAccess(
  deps: GoogleDeps,
  officeId: string,
): Promise<{ accessToken: string; connection: GoogleConnectionDoc }> {
  requireConfigured(deps.config);
  const connection = (await connectionRef(deps.db, officeId).get()).data() as
    | GoogleConnectionDoc
    | undefined;
  if (!connection) throw new RoomsError("failed-precondition", "Connect a Google account first.");
  try {
    const refreshToken = decryptToken(connection.refreshToken, deps.config.tokenKey, tokenContext(officeId));
    const { access_token } = await tokenRequest(deps, { grant_type: "refresh_token", refresh_token: refreshToken });
    return { accessToken: access_token, connection };
  } catch (error) {
    if (!(error instanceof InvalidGrantError)) throw error;
    await markReauthRequired(deps.db, officeId, connection);
    logger.warn("Google stopped accepting an office's access", { officeId });
    throw new RoomsError(
      "failed-precondition",
      "Google stopped accepting Board's access. Connect the account again.",
    );
  }
}

/**
 * A fresh access token for the office's Google account. When Google refuses
 * the stored grant, the office is marked as needing to connect again.
 */
export async function googleAccessToken(deps: GoogleDeps, officeId: string): Promise<string> {
  return (await refreshAccess(deps, officeId)).accessToken;
}

/** Google's reasons for a 403 that mean "too many requests" rather than "not allowed". */
const QUOTA_REASONS = ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "dailyLimitExceeded"];

/**
 * The calendars the office's Google account can see. When Google won't show
 * them to the account, the office is marked as needing to connect again, so
 * the admin is offered that.
 */
export async function officeCalendars(deps: GoogleDeps, officeId: string): Promise<GoogleCalendarOption[]> {
  const { accessToken, connection } = await refreshAccess(deps, officeId);
  try {
    return await createCalendarClient(deps.fetch, accessToken).listCalendars();
  } catch (error) {
    if (!(error instanceof GoogleApiError) || (error.status !== 401 && error.status !== 403)) throw error;
    if (QUOTA_REASONS.includes(error.reason ?? "")) {
      throw new RoomsError("failed-precondition", "Google is limiting Board's requests. Try again in a few minutes.");
    }
    await markReauthRequired(deps.db, officeId, connection);
    throw new RoomsError(
      "failed-precondition",
      "Google didn't let Board see the account's calendars. Connect the account again.",
    );
  }
}

/** Removes an office's Google connection and revokes its access. Returns whether there was one. */
export async function forgetGoogleConnection(deps: RevokeDeps, officeId: string): Promise<boolean> {
  const ref = connectionRef(deps.db, officeId);
  const connection = (await ref.get()).data() as GoogleConnectionDoc | undefined;
  if (!connection) return false;
  await ref.delete();
  await revokeUnlessShared(deps, connection);
  return true;
}

/**
 * Disconnects the office's Google account: unlinks every room's calendar,
 * clears the office's connection, and revokes Board's access.
 */
export async function disconnectGoogle(deps: GoogleDeps, officeId: string): Promise<void> {
  const office = officeRef(deps.db, officeId);
  const ref = connectionRef(deps.db, officeId);
  // One transaction, so the credential deleted is the one the office showed:
  // an account connected at the same moment is either cleared with it or
  // connected after, never left on the office without its credential.
  const { connection, unlinked } = await deps.db.runTransaction(async (tx) => {
    const rooms = await tx.get(office.collection("rooms"));
    const connection = (await tx.get(ref)).data() as GoogleConnectionDoc | undefined;
    // An office has tens of rooms, well inside one transaction.
    const linked = rooms.docs.filter((doc) => (doc.data() as RoomDoc).calendar);
    for (const room of linked) tx.update(room.ref, { calendar: null });
    tx.update(office, { google: null });
    tx.delete(ref);
    return { connection, unlinked: linked.length };
  });
  if (connection) await revokeUnlessShared({ ...deps, tokenKey: deps.config.tokenKey }, connection);
  logger.info("Google account disconnected", { officeId, unlinked });
}
