import { createHash, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from "firebase-functions/v2";
import { hashSecret } from "../oauth/store";
import { RoomsError } from "../rooms/errors";
import { FakeQuery, Timestamp, createFakeFirestore } from "../testing/fake-firestore";
import { CALENDAR_API } from "./calendar-client";
import {
  GOOGLE_AUTH_URL,
  GOOGLE_CONNECTIONS,
  GOOGLE_OAUTH_STATES,
  GOOGLE_REVOKE_URL,
  GOOGLE_TOKEN_URL,
  OAUTH_STATE_TTL_MS,
  REQUIRED_GOOGLE_SCOPES,
  completeGoogleConnect,
  disconnectGoogle,
  forgetGoogleConnection,
  googleAccessToken,
  officeCalendars,
  startGoogleConnect,
  type GoogleDeps,
} from "./oauth";
import { decryptToken, encryptToken } from "./token-crypto";

const NOW = Date.UTC(2026, 9, 13, 9, 0);
const KEY = randomBytes(32).toString("base64");
const CONFIG = { clientId: "client-1", clientSecret: "client-secret", tokenKey: KEY, appUrl: "https://board.test" };
const ALL_SCOPES = ["openid", "email", ...REQUIRED_GOOGLE_SCOPES].join(" ");
const CLAIMS = { aud: "client-1", iss: "https://accounts.google.com", email: "Rooms@Example.com", email_verified: true };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const idToken = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

let db: ReturnType<typeof createFakeFirestore>;
let now: number;
let google: ReturnType<typeof fakeGoogle>;

function fakeGoogle() {
  const state = {
    exchange: vi.fn(() =>
      json({ access_token: "at-1", refresh_token: "rt-1", scope: ALL_SCOPES, id_token: idToken(CLAIMS) }),
    ),
    refresh: vi.fn(() => json({ access_token: "at-2", expires_in: 3599 })),
    revoke: vi.fn(() => new Response(null, { status: 200 })),
    calendarList: vi.fn(() => json({ items: [] })),
    tokenBodies: [] as Record<string, string>[],
    revoked: [] as string[],
  };
  const fetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = input.toString();
    const body = init?.body as URLSearchParams | undefined;
    if (url === GOOGLE_TOKEN_URL) {
      state.tokenBodies.push(Object.fromEntries(body!));
      return body!.get("grant_type") === "authorization_code" ? state.exchange() : state.refresh();
    }
    if (url === GOOGLE_REVOKE_URL) {
      state.revoked.push(body!.get("token")!);
      return state.revoke();
    }
    if (url.startsWith(CALENDAR_API)) return state.calendarList();
    throw new Error(`Unexpected request to ${url}`);
  });
  return { ...state, fetch };
}

const deps = (config = CONFIG): GoogleDeps => ({
  db: db.asFirestore(),
  fetch: google.fetch as typeof fetch,
  now: () => now,
  config,
});

function seedConnection(officeId: string, email: string, refreshToken = "rt-old") {
  db.seed(`${GOOGLE_CONNECTIONS}/${officeId}`, {
    officeId,
    email,
    refreshToken: encryptToken(refreshToken, KEY, `${GOOGLE_CONNECTIONS}/${officeId}`),
    scopes: REQUIRED_GOOGLE_SCOPES,
    connectedBy: "admin",
    connectedAt: Timestamp.fromMillis(NOW - 1000),
    updatedAt: Timestamp.fromMillis(NOW - 1000),
  });
}

/** Starts a sign-in as `uid`, then comes back from Google with `query`. */
async function connect(query: Record<string, string> = { code: "code-1" }, uid = "admin") {
  const url = new URL(await startGoogleConnect(deps(), { officeId: "o1", uid }));
  const state = url.searchParams.get("state")!;
  return completeGoogleConnect(deps(), new URLSearchParams({ state, ...query }));
}

beforeEach(() => {
  vi.clearAllMocks();
  now = NOW;
  db = createFakeFirestore();
  google = fakeGoogle();
  db.seed("offices/o1", {
    name: "HQ",
    ownerId: "owner",
    memberIds: ["owner", "admin", "member"],
    adminIds: ["admin"],
    timeZone: "Europe/London",
  });
});

describe("startGoogleConnect", () => {
  it("sends the admin to Google with a one-time state and a PKCE challenge", async () => {
    const url = new URL(await startGoogleConnect(deps(), { officeId: "o1", uid: "admin" }));

    expect(`${url.origin}${url.pathname}`).toBe(GOOGLE_AUTH_URL);
    const params = Object.fromEntries(url.searchParams);
    expect(params).toMatchObject({
      client_id: "client-1",
      redirect_uri: "https://board.test/api/google/oauth/callback",
      response_type: "code",
      scope: ALL_SCOPES,
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
    });
    expect(params["state"]).toMatch(/^o1\.[\w-]{43}$/);

    const stored = db.read(`${GOOGLE_OAUTH_STATES}/${hashSecret(params["state"]!)}`)!;
    expect(stored).toMatchObject({ officeId: "o1", uid: "admin" });
    expect((stored["expiresAt"] as Timestamp).toMillis()).toBe(NOW + OAUTH_STATE_TTL_MS);
    const challenge = createHash("sha256").update(stored["verifier"] as string).digest("base64url");
    expect(params["code_challenge"]).toBe(challenge);
  });

  it("refuses while Google isn't set up", async () => {
    await expect(
      startGoogleConnect(deps({ ...CONFIG, clientId: "" }), { officeId: "o1", uid: "admin" }),
    ).rejects.toEqual(new RoomsError("failed-precondition", "Google Calendar isn't set up for this Board."));
  });
});

describe("completeGoogleConnect", () => {
  it("keeps the account's refresh token, encrypted, and shows the account on the office", async () => {
    await expect(connect()).resolves.toEqual({ officeId: "o1", outcome: "connected" });

    const [exchange] = google.tokenBodies;
    expect(exchange).toMatchObject({
      grant_type: "authorization_code",
      code: "code-1",
      client_id: "client-1",
      client_secret: "client-secret",
      redirect_uri: "https://board.test/api/google/oauth/callback",
    });
    const stateDoc = db.list(GOOGLE_OAUTH_STATES);
    expect(stateDoc).toEqual([]);

    const connection = db.read(`${GOOGLE_CONNECTIONS}/o1`)!;
    expect(connection).toMatchObject({ officeId: "o1", email: "rooms@example.com", connectedBy: "admin" });
    expect(connection["refreshToken"]).not.toContain("rt-1");
    expect(decryptToken(connection["refreshToken"] as string, KEY, `${GOOGLE_CONNECTIONS}/o1`)).toBe("rt-1");
    expect(db.read("offices/o1")?.["google"]).toMatchObject({
      email: "rooms@example.com",
      status: "connected",
      connectedBy: "admin",
    });
    expect(google.revoked).toEqual([]);
  });

  it("sends the verifier the challenge was made from", async () => {
    const url = new URL(await startGoogleConnect(deps(), { officeId: "o1", uid: "admin" }));
    const state = url.searchParams.get("state")!;
    await completeGoogleConnect(deps(), new URLSearchParams({ state, code: "c" }));
    const verifier = google.tokenBodies[0]!["code_verifier"]!;
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(url.searchParams.get("code_challenge"));
  });

  it("works once per sign-in, and only for ten minutes", async () => {
    const url = new URL(await startGoogleConnect(deps(), { officeId: "o1", uid: "admin" }));
    const query = new URLSearchParams({ state: url.searchParams.get("state")!, code: "c" });
    await completeGoogleConnect(deps(), query);
    await expect(completeGoogleConnect(deps(), query)).resolves.toEqual({ officeId: "o1", outcome: "expired" });

    now = NOW;
    const late = new URL(await startGoogleConnect(deps(), { officeId: "o1", uid: "admin" }));
    now = NOW + OAUTH_STATE_TTL_MS;
    await expect(
      completeGoogleConnect(deps(), new URLSearchParams({ state: late.searchParams.get("state")!, code: "c" })),
    ).resolves.toEqual({ officeId: "o1", outcome: "expired" });
    expect(google.exchange).toHaveBeenCalledTimes(1);
  });

  it("returns to the office named in a state it never issued, without connecting", async () => {
    const forged = new URLSearchParams({ state: `o1.${"a".repeat(43)}`, code: "c" });
    await expect(completeGoogleConnect(deps(), forged)).resolves.toEqual({ officeId: "o1", outcome: "expired" });
  });

  it("can't tell where to return for a malformed state", async () => {
    for (const state of ["", "o1", "../evil.abc", `o/1.${"a".repeat(43)}`]) {
      await expect(completeGoogleConnect(deps(), new URLSearchParams({ state, code: "c" }))).resolves.toEqual({
        officeId: null,
        outcome: "error",
      });
    }
  });

  it("reports an admin saying no, or Google failing the sign-in", async () => {
    await expect(connect({ error: "access_denied" })).resolves.toEqual({ officeId: "o1", outcome: "denied" });
    await expect(connect({ error: "server_error" })).resolves.toEqual({ officeId: "o1", outcome: "error" });
    expect(google.exchange).not.toHaveBeenCalled();
  });

  it("refuses someone who stopped being an admin, or an office that's gone", async () => {
    const url = new URL(await startGoogleConnect(deps(), { officeId: "o1", uid: "admin" }));
    db.seed("offices/o1", { ...db.read("offices/o1"), adminIds: [] });
    await expect(
      completeGoogleConnect(deps(), new URLSearchParams({ state: url.searchParams.get("state")!, code: "c" })),
    ).resolves.toEqual({ officeId: "o1", outcome: "forbidden" });

    const second = new URL(await startGoogleConnect(deps(), { officeId: "o1", uid: "owner" }));
    await db.doc("offices/o1").delete();
    await expect(
      completeGoogleConnect(deps(), new URLSearchParams({ state: second.searchParams.get("state")!, code: "c" })),
    ).resolves.toEqual({ officeId: "o1", outcome: "forbidden" });
    expect(google.exchange).not.toHaveBeenCalled();
  });

  it("reports a code Google won't exchange", async () => {
    google.exchange.mockReturnValueOnce(json({ error: "invalid_grant" }, 400));
    await expect(connect()).resolves.toEqual({ officeId: "o1", outcome: "error" });
    google.exchange.mockReturnValueOnce(json({ error: "invalid_client" }, 401));
    await expect(connect()).resolves.toEqual({ officeId: "o1", outcome: "error" });
    google.exchange.mockReturnValueOnce(new Response("<html>", { status: 500 }));
    await expect(connect()).resolves.toEqual({ officeId: "o1", outcome: "error" });
    expect(logger.error).toHaveBeenCalledTimes(3);
    expect(db.list(GOOGLE_CONNECTIONS)).toEqual([]);
  });

  it("gives back access that left out a scope rooms need", async () => {
    google.exchange.mockReturnValueOnce(
      json({ access_token: "at-1", refresh_token: "rt-1", scope: "openid email", id_token: idToken(CLAIMS) }),
    );
    await expect(connect()).resolves.toEqual({ officeId: "o1", outcome: "scopes" });
    expect(google.revoked).toEqual(["rt-1"]);
    google.exchange.mockReturnValueOnce(json({ access_token: "at-1", refresh_token: "rt-2", id_token: idToken(CLAIMS) }));
    await expect(connect()).resolves.toEqual({ officeId: "o1", outcome: "scopes" });
    expect(db.list(GOOGLE_CONNECTIONS)).toEqual([]);
    expect(db.read("offices/o1")?.["google"]).toBeUndefined();
  });

  it("keeps the grant an office uses when an access that left out a scope is refused", async () => {
    const narrow = () =>
      json({ access_token: "at-1", refresh_token: "rt-1", scope: "openid email", id_token: idToken(CLAIMS) });
    // This office connecting its own account again, or an account another office uses.
    for (const officeId of ["o1", "o2"]) {
      db = createFakeFirestore();
      db.seed("offices/o1", { adminIds: ["admin"], ownerId: "owner", memberIds: ["admin", "owner"] });
      seedConnection(officeId, "rooms@example.com");
      google.exchange.mockReturnValueOnce(narrow());
      await expect(connect()).resolves.toEqual({ officeId: "o1", outcome: "scopes" });
    }
    expect(google.revoked).toEqual([]);
  });

  it("gives back access that came without a refresh token or a usable identity", async () => {
    google.exchange.mockReturnValueOnce(json({ access_token: "at-1", scope: ALL_SCOPES, id_token: idToken(CLAIMS) }));
    await expect(connect()).resolves.toEqual({ officeId: "o1", outcome: "error" });
    expect(google.revoked).toEqual(["at-1"]);

    for (const id_token of [
      undefined,
      "not-a-jwt",
      idToken({ ...CLAIMS, aud: "someone-else" }),
      idToken({ ...CLAIMS, iss: "https://evil.example" }),
      idToken({ ...CLAIMS, iss: undefined }),
      idToken({ ...CLAIMS, email: undefined }),
      idToken({ ...CLAIMS, email_verified: false }),
    ]) {
      google.exchange.mockReturnValueOnce(json({ access_token: "at", refresh_token: "rt", scope: ALL_SCOPES, id_token }));
      await expect(connect()).resolves.toEqual({ officeId: "o1", outcome: "error" });
    }
    expect(db.list(GOOGLE_CONNECTIONS)).toEqual([]);
    // With no account to check, a grant an office may use is left alone.
    expect(google.revoked).toEqual(["at-1"]);
  });

  it("accepts an audience list and the bare issuer", async () => {
    google.exchange.mockReturnValueOnce(
      json({
        access_token: "at",
        refresh_token: "rt",
        scope: ALL_SCOPES,
        id_token: idToken({ ...CLAIMS, aud: ["client-1", "other"], iss: "accounts.google.com" }),
      }),
    );
    await expect(connect()).resolves.toMatchObject({ outcome: "connected" });
  });

  it("keeps the grant when the same account connects again", async () => {
    seedConnection("o1", "rooms@example.com");
    await connect();
    expect(google.revoked).toEqual([]);
  });

  it("revokes the account it replaces, unless another office still uses it", async () => {
    seedConnection("o1", "old@example.com", "rt-old");
    await connect();
    expect(google.revoked).toEqual(["rt-old"]);

    seedConnection("o1", "shared@example.com", "rt-shared");
    seedConnection("o2", "shared@example.com", "rt-other");
    await connect();
    expect(google.revoked).toEqual(["rt-old"]);
  });
});

describe("completeGoogleConnect, once connected", () => {
  it("reports the account connected even if giving back the one it replaced fails", async () => {
    seedConnection("o1", "old@example.com", "rt-old");
    vi.spyOn(FakeQuery.prototype, "get").mockRejectedValueOnce(new Error("unavailable"));

    await expect(connect()).resolves.toEqual({ officeId: "o1", outcome: "connected" });
    expect(db.read("offices/o1")?.["google"]).toMatchObject({ email: "rooms@example.com", status: "connected" });
    // Not knowing whether another office uses the old account, it's left alone.
    expect(google.revoked).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith("Couldn't check whether a Google account is still in use", {
      officeId: "o1",
      error: new Error("unavailable"),
    });
  });
});

describe("googleAccessToken", () => {
  it("trades the stored refresh token for an access token", async () => {
    seedConnection("o1", "rooms@example.com", "rt-stored");
    await expect(googleAccessToken(deps(), "o1")).resolves.toBe("at-2");
    expect(google.tokenBodies[0]).toMatchObject({ grant_type: "refresh_token", refresh_token: "rt-stored" });
  });

  it("needs Google set up and an account connected", async () => {
    await expect(googleAccessToken(deps({ ...CONFIG, clientId: "" }), "o1")).rejects.toMatchObject({
      code: "failed-precondition",
    });
    await expect(googleAccessToken(deps(), "o1")).rejects.toEqual(
      new RoomsError("failed-precondition", "Connect a Google account first."),
    );
  });

  it("marks the office to connect again once Google refuses the grant", async () => {
    seedConnection("o1", "rooms@example.com");
    db.seed("offices/o1", { ...db.read("offices/o1"), google: { email: "rooms@example.com", status: "connected" } });
    google.refresh.mockReturnValueOnce(json({ error: "invalid_grant" }, 400));

    await expect(googleAccessToken(deps(), "o1")).rejects.toEqual(
      new RoomsError("failed-precondition", "Google stopped accepting Board's access. Connect the account again."),
    );
    expect(db.read("offices/o1")?.["google"]).toEqual({ email: "rooms@example.com", status: "reauth_required" });
  });

  it("leaves an account connected or disconnected while Google was refusing the one before", async () => {
    const google1 = { email: "rooms@example.com", status: "connected" };
    for (const meanwhile of ["reconnected", "disconnected"]) {
      seedConnection("o1", "rooms@example.com", "rt-old");
      db.seed("offices/o1", { ...db.read("offices/o1"), google: google1 });
      google.refresh.mockImplementationOnce(() => {
        if (meanwhile === "reconnected") {
          seedConnection("o1", "new@example.com", "rt-new");
          db.seed("offices/o1", { ...db.read("offices/o1"), google: { email: "new@example.com", status: "connected" } });
        } else {
          void db.doc(`${GOOGLE_CONNECTIONS}/o1`).delete();
          db.seed("offices/o1", { ...db.read("offices/o1"), google: null });
        }
        return json({ error: "invalid_grant" }, 400);
      });

      await expect(googleAccessToken(deps(), "o1")).rejects.toMatchObject({ code: "failed-precondition" });
      expect(db.read("offices/o1")?.["google"]).toEqual(
        meanwhile === "reconnected" ? { email: "new@example.com", status: "connected" } : null,
      );
    }
  });

  it("passes on other failures", async () => {
    seedConnection("o1", "rooms@example.com");
    google.refresh.mockReturnValueOnce(json({}, 503));
    await expect(googleAccessToken(deps(), "o1")).rejects.toThrow("Google token request failed (503 ).");
  });
});

describe("officeCalendars", () => {
  beforeEach(() => seedConnection("o1", "rooms@example.com"));

  it("lists the account's calendars", async () => {
    google.calendarList.mockReturnValueOnce(json({ items: [{ id: "a", summary: "A", accessRole: "reader" }] }));
    await expect(officeCalendars(deps(), "o1")).resolves.toEqual([
      { id: "a", name: "A", access: "reader", primary: false, isResource: false },
    ]);
  });

  it("asks to connect again when Google won't show the list, and offers it", async () => {
    const forbidden = { error: { errors: [{ reason: "insufficientPermissions" }] } };
    google.calendarList.mockReturnValueOnce(json(forbidden, 403)).mockReturnValueOnce(json({}, 401));
    for (let i = 0; i < 2; i += 1) {
      db.seed("offices/o1", { ...db.read("offices/o1"), google: { email: "rooms@example.com", status: "connected" } });
      await expect(officeCalendars(deps(), "o1")).rejects.toEqual(
        new RoomsError(
          "failed-precondition",
          "Google didn't let Board see the account's calendars. Connect the account again.",
        ),
      );
      expect(db.read("offices/o1")?.["google"]).toEqual({ email: "rooms@example.com", status: "reauth_required" });
    }
  });

  it("asks to try again later when Google is limiting requests", async () => {
    db.seed("offices/o1", { ...db.read("offices/o1"), google: { email: "rooms@example.com", status: "connected" } });
    google.calendarList.mockReturnValueOnce(json({ error: { errors: [{ reason: "rateLimitExceeded" }] } }, 403));
    await expect(officeCalendars(deps(), "o1")).rejects.toEqual(
      new RoomsError("failed-precondition", "Google is limiting Board's requests. Try again in a few minutes."),
    );
    expect(db.read("offices/o1")?.["google"]).toEqual({ email: "rooms@example.com", status: "connected" });
  });

  it("passes on other failures", async () => {
    google.calendarList.mockReturnValueOnce(json({}, 500));
    await expect(officeCalendars(deps(), "o1")).rejects.toMatchObject({ status: 500 });
  });
});

describe("disconnectGoogle", () => {
  it("unlinks the rooms, clears the office's account and revokes it", async () => {
    seedConnection("o1", "rooms@example.com", "rt-1");
    db.seed("offices/o1", { ...db.read("offices/o1"), google: { email: "rooms@example.com" } });
    db.seed("offices/o1/rooms/r1", { name: "Boardroom", calendar: { id: "c1", name: "C1", access: "writer" } });
    db.seed("offices/o1/rooms/r2", { name: "Huddle", calendar: null });

    await disconnectGoogle(deps(), "o1");

    expect(db.read("offices/o1")?.["google"]).toBeNull();
    expect(db.read("offices/o1/rooms/r1")?.["calendar"]).toBeNull();
    expect(db.read("offices/o1/rooms/r2")).toEqual({ name: "Huddle", calendar: null });
    expect(db.list(GOOGLE_CONNECTIONS)).toEqual([]);
    expect(google.revoked).toEqual(["rt-1"]);
    expect(logger.info).toHaveBeenCalledWith("Google account disconnected", { officeId: "o1", unlinked: 1 });
  });

  it("tidies up even with no connection left to revoke", async () => {
    await disconnectGoogle(deps(), "o1");
    expect(db.read("offices/o1")?.["google"]).toBeNull();
    expect(google.fetch).not.toHaveBeenCalled();
  });
});

describe("forgetGoogleConnection", () => {
  const revokeDeps = () => ({ db: db.asFirestore(), fetch: google.fetch as typeof fetch, tokenKey: KEY });

  it("says whether there was a connection", async () => {
    await expect(forgetGoogleConnection(revokeDeps(), "o1")).resolves.toBe(false);
    seedConnection("o1", "rooms@example.com");
    await expect(forgetGoogleConnection(revokeDeps(), "o1")).resolves.toBe(true);
  });

  it("deletes a connection whose token can't be read, without revoking", async () => {
    seedConnection("o1", "rooms@example.com");
    await forgetGoogleConnection({ ...revokeDeps(), tokenKey: randomBytes(32).toString("base64") }, "o1");
    expect(db.list(GOOGLE_CONNECTIONS)).toEqual([]);
    expect(google.revoked).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith("Couldn't decrypt a Google token to revoke it", expect.anything());
  });

  it("logs a revoke Google refused or that never arrived", async () => {
    seedConnection("o1", "rooms@example.com");
    google.revoke.mockReturnValueOnce(new Response(null, { status: 400 }));
    await forgetGoogleConnection(revokeDeps(), "o1");
    expect(logger.warn).toHaveBeenCalledWith("Google didn't revoke a token", { status: 400 });

    seedConnection("o1", "rooms@example.com");
    google.revoke.mockImplementationOnce(() => {
      throw new Error("offline");
    });
    await forgetGoogleConnection(revokeDeps(), "o1");
    expect(logger.warn).toHaveBeenCalledWith("Couldn't revoke a Google token", expect.anything());
  });
});
