/**
 * Plays an AI app connecting to Board, such as Claude or ChatGPT: the OAuth client that registers
 * itself, sends the person to Board to approve it, and trades what comes back for tokens.
 *
 * Board is the authorization server as well as the MCP server, on the web app's own origin, so
 * every request here goes to the Hosting emulator, which hands `/oauth/**` and the discovery
 * documents to the functions as production's Hosting does.
 */
import { createHash, randomBytes } from "node:crypto";

import { type APIRequestContext, type APIResponse, expect } from "@playwright/test";

import { type TestUser } from "../emulator/accounts";
import { HOSTING_URL } from "../emulator/constants";
import { assertOk } from "../emulator/firestore";
import { callFunctionOk } from "../emulator/functions";

/**
 * The issuer, and the origin of every endpoint it advertises.
 */
export const ISSUER = HOSTING_URL;

/**
 * The MCP endpoint, which is also the resource every token is issued for.
 */
export const MCP_URL = `${HOSTING_URL}/mcp`;

/**
 * Where a desktop app listens for the browser to come back to it. Nothing listens here: a test
 * that drives the browser catches the redirect before it is sent.
 */
export const LOOPBACK_REDIRECT_URI = "http://127.0.0.1:53682/callback";

/**
 * An app registered with Board.
 */
export type RegisteredClient = {
  readonly clientId: string;
  /**
   * Its secret, for a confidential client. A public client, as every desktop and browser app is,
   * has none.
   */
  readonly clientSecret?: string;
  readonly redirectUri: string;
};

/**
 * What the token endpoint hands an app for a grant.
 */
export type Tokens = {
  readonly access_token: string;
  readonly refresh_token: string;
  readonly token_type: string;
  readonly expires_in: number;
  readonly scope: string;
};

/**
 * A PKCE verifier and the S256 challenge made from it.
 */
export type Pkce = { readonly verifier: string; readonly challenge: string };

export function newPkce(): Pkce {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/**
 * Registers an app with Board's dynamic client registration endpoint, as an app does the first
 * time someone adds Board to it.
 */
export async function registerClient(
  request: APIRequestContext,
  {
    name = "E2E Assistant",
    redirectUri = LOOPBACK_REDIRECT_URI,
    authMethod = "none",
  }: {
    readonly name?: string;
    readonly redirectUri?: string;
    readonly authMethod?: "none" | "client_secret_post" | "client_secret_basic";
  } = {},
): Promise<RegisteredClient> {
  const response = await request.post(`${ISSUER}/oauth/register`, {
    data: {
      client_name: name,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: authMethod,
    },
  });
  await assertOk(response, "register an OAuth client");
  const body = (await response.json()) as { client_id: string; client_secret?: string };
  return {
    clientId: body.client_id,
    ...(body.client_secret ? { clientSecret: body.client_secret } : {}),
    redirectUri,
  };
}

/**
 * The address an app sends the person's browser to, to ask for access to their boards.
 */
export function authorizationUrl(
  client: RegisteredClient,
  pkce: Pkce,
  { state = randomBytes(8).toString("hex"), scope = "boards offline_access" } = {},
): string {
  const url = new URL(`${ISSUER}/oauth/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
    state,
    scope,
    resource: MCP_URL,
  }).toString();
  return url.toString();
}

/**
 * Follows the authorization request as far as Board's consent page, without a browser, and
 * resolves to the id of the request the page would show.
 */
export async function startAuthorization(
  request: APIRequestContext,
  client: RegisteredClient,
  pkce: Pkce,
  options: { readonly state?: string; readonly scope?: string } = {},
): Promise<string> {
  const response = await request.get(authorizationUrl(client, pkce, options), { maxRedirects: 0 });
  expect(response.status(), await response.text()).toBe(302);
  const consent = new URL(response.headers()["location"] ?? "");
  expect(`${consent.origin}${consent.pathname}`).toBe(`${HOSTING_URL}/connect`);
  const requestId = consent.searchParams.get("request");
  expect(requestId).toBeTruthy();
  return requestId as string;
}

/**
 * Decides a pending request as `person`, through the callable the consent page calls, and
 * resolves to the address the page then sends the browser to: the app's redirect URI.
 */
export async function decide(
  request: APIRequestContext,
  person: TestUser,
  requestId: string,
  approve: boolean,
): Promise<URL> {
  const { redirectUrl } = await callFunctionOk<{ redirectUrl: string }>(
    request,
    "decideMcpConnectRequest",
    { requestId, approve },
    person.idToken,
  );
  return new URL(redirectUrl);
}

/**
 * Calls the token endpoint as `client`, authenticating it the way it registered to.
 */
export function postToken(
  request: APIRequestContext,
  client: RegisteredClient,
  params: Record<string, string>,
): Promise<APIResponse> {
  const form: Record<string, string> = { ...params, client_id: client.clientId };
  if (client.clientSecret) form["client_secret"] = client.clientSecret;
  return request.post(`${ISSUER}/oauth/token`, { form });
}

/**
 * Trades an authorization code for tokens, proving the code is the app's with the PKCE verifier.
 */
export async function exchangeCode(
  request: APIRequestContext,
  client: RegisteredClient,
  code: string,
  pkce: Pkce,
): Promise<Tokens> {
  const response = await postToken(request, client, {
    grant_type: "authorization_code",
    code,
    code_verifier: pkce.verifier,
    redirect_uri: client.redirectUri,
    resource: MCP_URL,
  });
  await assertOk(response, "exchange an authorization code");
  return (await response.json()) as Tokens;
}

/**
 * Connects a new app to Board as `person`, the whole way through, without a browser: registration,
 * authorization, approval and the code exchange. For a test whose subject is what a connected app
 * can do rather than how it connected.
 */
export async function connectApp(
  request: APIRequestContext,
  person: TestUser,
  options: { readonly name?: string } = {},
): Promise<{ readonly client: RegisteredClient; readonly tokens: Tokens }> {
  const client = await registerClient(request, options);
  const pkce = newPkce();
  const requestId = await startAuthorization(request, client, pkce);
  const redirect = await decide(request, person, requestId, true);
  const code = redirect.searchParams.get("code");
  expect(code, redirect.toString()).toBeTruthy();
  return { client, tokens: await exchangeCode(request, client, code as string, pkce) };
}
