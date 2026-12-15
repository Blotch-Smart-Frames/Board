/**
 * The OAuth side of connecting an AI app: registration, the checks on an authorization request,
 * the code exchange with PKCE, refresh-token rotation and revocation.
 *
 * Each of these guards someone's boards from an app they never approved, or from an app that has
 * lost their approval, so each refusal is checked next to the same request made properly. The
 * person's approval is given through the callable the consent page calls, since the page itself
 * has a spec of its own.
 */
import { createHash } from "node:crypto";

import { type APIRequestContext, type APIResponse } from "@playwright/test";

import { readDocument } from "../emulator/firestore";
import { callableErrorStatus, callFunction } from "../emulator/functions";
import { expect, test } from "../fixtures/test-fixtures";
import { postMcp } from "./mcp-client";
import {
  authorizationUrl,
  connectApp,
  decide,
  exchangeCode,
  ISSUER,
  newPkce,
  postToken,
  registerClient,
  startAuthorization,
  type Tokens,
} from "./oauth-client";

/**
 * Where Board keeps a token: under the SHA-256 of the token, never the token itself.
 */
const tokenPath = (token: string) =>
  `oauthTokens/${createHash("sha256").update(token).digest("hex")}`;

/**
 * Whether the MCP endpoint still takes `accessToken`.
 */
async function mcpStatus(request: APIRequestContext, accessToken: string): Promise<number> {
  return (await postMcp(request, accessToken, "tools/list")).status();
}

async function oauthError(response: APIResponse): Promise<string | undefined> {
  return ((await response.json()) as { error?: string }).error;
}

/**
 * Follows an authorization request without a browser and resolves to the address Board redirects
 * to, for a request Board answers straight back to the app.
 */
async function authorizeRedirect(request: APIRequestContext, url: URL): Promise<URL> {
  const response = await request.get(url.toString(), { maxRedirects: 0 });
  expect(response.status(), await response.text()).toBe(302);
  return new URL(response.headers()["location"] ?? "");
}

test.describe("MCP - App registration", () => {
  test("registers a desktop app as a public client, without a secret", async ({ request }) => {
    const response = await request.post(`${ISSUER}/oauth/register`, {
      data: {
        client_name: "E2E Desktop Assistant",
        redirect_uris: ["http://127.0.0.1:53682/callback"],
        token_endpoint_auth_method: "none",
      },
    });

    expect(response.status()).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      client_name: "E2E Desktop Assistant",
      redirect_uris: ["http://127.0.0.1:53682/callback"],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
    });
    expect(body["client_id"]).toEqual(expect.any(String));
    expect(body).not.toHaveProperty("client_secret");
  });

  test("gives a server-side app a secret, and asks for it at the token endpoint", async ({
    request,
    testUser,
  }) => {
    const client = await registerClient(request, {
      redirectUri: "https://assistant.example/oauth/callback",
      authMethod: "client_secret_post",
    });
    expect(client.clientSecret).toEqual(expect.any(String));

    const pkce = newPkce();
    const requestId = await startAuthorization(request, client, pkce);
    const code = (await decide(request, testUser, requestId, true)).searchParams.get("code") ?? "";
    const exchange = {
      grant_type: "authorization_code",
      code,
      code_verifier: pkce.verifier,
      redirect_uri: client.redirectUri,
    };

    const withoutSecret = await postToken(
      request,
      { ...client, clientSecret: undefined },
      exchange,
    );
    expect(withoutSecret.status()).toBe(401);
    expect(await oauthError(withoutSecret)).toBe("invalid_client");
    const wrongSecret = await postToken(
      request,
      { ...client, clientSecret: "secret_not-the-one-board-issued" },
      exchange,
    );
    expect(wrongSecret.status()).toBe(401);

    // A refused client never reached the code, which still works for the app that owns it.
    const withSecret = await postToken(request, client, exchange);
    expect(withSecret.status(), await withSecret.text()).toBe(200);
  });

  test("refuses to register an app that would send people's codes over the open web", async ({
    request,
  }) => {
    for (const redirectUri of [
      "http://assistant.example/callback",
      "javascript:alert(1)",
      "https://assistant.example/callback#fragment",
    ]) {
      const response = await request.post(`${ISSUER}/oauth/register`, {
        data: { client_name: "E2E Assistant", redirect_uris: [redirectUri] },
      });
      expect(response.status(), redirectUri).toBe(400);
      expect(await oauthError(response), redirectUri).toBe("invalid_redirect_uri");
    }
  });
});

test.describe("MCP - Authorization requests", () => {
  test("refuses to send a person anywhere the app didn't register, or for an app it doesn't know", async ({
    request,
  }) => {
    const client = await registerClient(request);
    const pkce = newPkce();

    const elsewhere = new URL(authorizationUrl(client, pkce));
    elsewhere.searchParams.set("redirect_uri", "https://attacker.example/callback");
    const unknownClient = new URL(authorizationUrl(client, pkce));
    unknownClient.searchParams.set("client_id", "client_board-never-registered");

    for (const url of [elsewhere, unknownClient]) {
      // Answered with a page of Board's own rather than a redirect, so the endpoint can't be used
      // to bounce someone to an address of an attacker's choosing.
      const response = await request.get(url.toString(), { maxRedirects: 0 });
      expect(response.status(), url.toString()).toBe(400);
      expect(response.headers()["location"]).toBeUndefined();
      expect(await response.text()).toContain("Can't connect to Board");
    }

    // A desktop app picks a new port each time it listens, so any port on its loopback address is
    // its own.
    const otherPort = new URL(authorizationUrl(client, pkce));
    otherPort.searchParams.set("redirect_uri", "http://127.0.0.1:61000/callback");
    const consent = await authorizeRedirect(request, otherPort);
    expect(consent.pathname).toBe("/connect");
  });

  test("sends an app that skips PKCE, or names another resource, back with an error", async ({
    request,
  }) => {
    const client = await registerClient(request);
    const pkce = newPkce();
    const cases: [string, (url: URL) => void, string][] = [
      ["no challenge", (url) => url.searchParams.delete("code_challenge"), "invalid_request"],
      [
        "the plain method",
        (url) => url.searchParams.set("code_challenge_method", "plain"),
        "invalid_request",
      ],
      [
        "another resource",
        (url) => url.searchParams.set("resource", "https://other.example/mcp"),
        "invalid_target",
      ],
      [
        "a response type other than code",
        (url) => url.searchParams.set("response_type", "token"),
        "unsupported_response_type",
      ],
    ];

    for (const [name, change, error] of cases) {
      const url = new URL(authorizationUrl(client, pkce, { state: "state-from-the-app" }));
      change(url);
      const returned = await authorizeRedirect(request, url);
      expect(returned.toString(), name).toMatch(/^http:\/\/127\.0\.0\.1:53682\/callback\?/);
      expect(returned.searchParams.get("error"), name).toBe(error);
      expect(returned.searchParams.get("state"), name).toBe("state-from-the-app");
      expect(returned.searchParams.get("iss"), name).toBe(ISSUER);
    }
  });

  test("lets only someone signed in decide a request", async ({ request, testUser }) => {
    const client = await registerClient(request);
    const requestId = await startAuthorization(request, client, newPkce());

    const signedOut = await callFunction(request, "decideMcpConnectRequest", {
      requestId,
      approve: true,
    });
    expect(signedOut.status()).toBe(401);
    expect(await callableErrorStatus(signedOut)).toBe("UNAUTHENTICATED");

    // Refused before it was read, the request is still there for its person to decide.
    const redirect = await decide(request, testUser, requestId, true);
    expect(redirect.searchParams.get("code")).toBeTruthy();
  });
});

test.describe("MCP - Codes and tokens", () => {
  test("trades a code for tokens only with the verifier that made its challenge, and only once", async ({
    request,
    testUser,
  }) => {
    const client = await registerClient(request);

    // A wrong verifier spends the code, so nobody can go on guessing against a stolen one.
    const guessed = newPkce();
    const guessedCode =
      (
        await decide(request, testUser, await startAuthorization(request, client, guessed), true)
      ).searchParams.get("code") ?? "";
    const wrongVerifier = await postToken(request, client, {
      grant_type: "authorization_code",
      code: guessedCode,
      code_verifier: newPkce().verifier,
      redirect_uri: client.redirectUri,
    });
    expect(wrongVerifier.status()).toBe(400);
    expect(await oauthError(wrongVerifier)).toBe("invalid_grant");
    const afterGuess = await postToken(request, client, {
      grant_type: "authorization_code",
      code: guessedCode,
      code_verifier: guessed.verifier,
      redirect_uri: client.redirectUri,
    });
    expect(await oauthError(afterGuess)).toBe("invalid_grant");

    const pkce = newPkce();
    const code =
      (
        await decide(request, testUser, await startAuthorization(request, client, pkce), true)
      ).searchParams.get("code") ?? "";
    const tokens = await exchangeCode(request, client, code, pkce);
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600 });
    expect(await mcpStatus(request, tokens.access_token)).toBe(200);

    const replayed = await postToken(request, client, {
      grant_type: "authorization_code",
      code,
      code_verifier: pkce.verifier,
      redirect_uri: client.redirectUri,
    });
    expect(await oauthError(replayed)).toBe("invalid_grant");
  });

  test("refuses a code to any app but the one it was issued to", async ({ request, testUser }) => {
    const client = await registerClient(request);
    const otherApp = await registerClient(request, { name: "Another Assistant" });
    const pkce = newPkce();
    const code =
      (
        await decide(request, testUser, await startAuthorization(request, client, pkce), true)
      ).searchParams.get("code") ?? "";

    const stolen = await postToken(request, otherApp, {
      grant_type: "authorization_code",
      code,
      code_verifier: pkce.verifier,
      redirect_uri: otherApp.redirectUri,
    });
    expect(stolen.status()).toBe(400);
    expect(await oauthError(stolen)).toBe("invalid_grant");
  });

  test("rotates the refresh token each time it is used", async ({ request, testUser }) => {
    const { client, tokens } = await connectApp(request, testUser);

    const refreshed = await postToken(request, client, {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
    });
    expect(refreshed.status(), await refreshed.text()).toBe(200);
    const next = (await refreshed.json()) as Tokens;
    expect(next.access_token).not.toBe(tokens.access_token);
    expect(next.refresh_token).not.toBe(tokens.refresh_token);
    expect(await mcpStatus(request, next.access_token)).toBe(200);

    // The old refresh token went with the new pair, so a copy someone else kept is worthless.
    const replayed = await postToken(request, client, {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
    });
    expect(replayed.status()).toBe(400);
    expect(await oauthError(replayed)).toBe("invalid_grant");

    // A refresh token works only for the app it was issued to.
    const otherApp = await registerClient(request, { name: "Another Assistant" });
    const borrowed = await postToken(request, otherApp, {
      grant_type: "refresh_token",
      refresh_token: next.refresh_token,
    });
    expect(await oauthError(borrowed)).toBe("invalid_grant");
  });

  test("ends the whole connection when the app revokes its refresh token", async ({
    request,
    testUser,
  }) => {
    const { client, tokens } = await connectApp(request, testUser);
    expect(await mcpStatus(request, tokens.access_token)).toBe(200);
    const grantId = (
      await readDocument<{ grantId: string }>(request, tokenPath(tokens.refresh_token))
    )?.grantId;
    expect(grantId).toBeTruthy();

    const revoked = await request.post(`${ISSUER}/oauth/revoke`, {
      form: { token: tokens.refresh_token, client_id: client.clientId },
    });
    expect(revoked.status()).toBe(200);

    expect(await mcpStatus(request, tokens.access_token)).toBe(401);
    const refreshed = await postToken(request, client, {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
    });
    expect(await oauthError(refreshed)).toBe("invalid_grant");
    expect(await readDocument(request, `oauthGrants/${grantId}`)).toBeUndefined();
  });

  test("drops only the access token an app revokes, keeping the connection", async ({
    request,
    testUser,
  }) => {
    const { client, tokens } = await connectApp(request, testUser);

    const revoked = await request.post(`${ISSUER}/oauth/revoke`, {
      form: { token: tokens.access_token, client_id: client.clientId },
    });
    expect(revoked.status()).toBe(200);
    expect(await mcpStatus(request, tokens.access_token)).toBe(401);

    const refreshed = await postToken(request, client, {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
    });
    expect(refreshed.status(), await refreshed.text()).toBe(200);
    expect(await mcpStatus(request, ((await refreshed.json()) as Tokens).access_token)).toBe(200);
  });

  test("ignores a revocation from an app that doesn't hold the token", async ({
    request,
    testUser,
  }) => {
    const { tokens } = await connectApp(request, testUser);
    const otherApp = await registerClient(request, { name: "Another Assistant" });

    const revoked = await request.post(`${ISSUER}/oauth/revoke`, {
      form: { token: tokens.refresh_token, client_id: otherApp.clientId },
    });
    // Answered as any unknown token is, so the other app learns nothing about it.
    expect(revoked.status()).toBe(200);
    expect(await mcpStatus(request, tokens.access_token)).toBe(200);
  });
});
