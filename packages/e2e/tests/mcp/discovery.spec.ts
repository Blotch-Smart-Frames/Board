/**
 * How an AI app finds out where to connect: Board's MCP endpoint turns away a request without a
 * token with a pointer to its protected-resource document, which names Board as the authorization
 * server, whose own document lists every endpoint the app goes on to use.
 *
 * An app follows these links rather than being configured with them, so a wrong address in any of
 * them stops people connecting at all. Each is read through the Hosting emulator, on the web app's
 * own origin, as an app reaches the deployed ones.
 */
import { expect, test } from "../fixtures/test-fixtures";
import { postMcp } from "./mcp-client";
import { ISSUER, MCP_URL } from "./oauth-client";

const PROTECTED_RESOURCE_URL = `${ISSUER}/.well-known/oauth-protected-resource/mcp`;

test.describe("MCP - Discovery", () => {
  test("turns away a request without a token, pointing the app to where it signs in", async ({
    request,
  }) => {
    const response = await postMcp(request, undefined, "initialize", {});

    expect(response.status()).toBe(401);
    const challenge = response.headers()["www-authenticate"] ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${PROTECTED_RESOURCE_URL}"`);
    expect(challenge).toContain('scope="boards"');
    // Browser-based clients can only follow the pointer if they are allowed to read it.
    expect(response.headers()["access-control-expose-headers"]).toContain("www-authenticate");
  });

  test("names Board as the authorization server for its MCP endpoint", async ({ request }) => {
    for (const url of [PROTECTED_RESOURCE_URL, `${ISSUER}/.well-known/oauth-protected-resource`]) {
      const response = await request.get(url);
      expect(response.status(), url).toBe(200);
      expect(await response.json(), url).toMatchObject({
        resource: MCP_URL,
        authorization_servers: [ISSUER],
        scopes_supported: ["boards"],
        resource_name: "Board",
      });
    }
  });

  test("lists every endpoint an app uses, on Board's own origin", async ({ request }) => {
    const response = await request.get(`${ISSUER}/.well-known/oauth-authorization-server`);

    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/oauth/authorize`,
      token_endpoint: `${ISSUER}/oauth/token`,
      registration_endpoint: `${ISSUER}/oauth/register`,
      revocation_endpoint: `${ISSUER}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      // PKCE with S256 is the only way to ask for a code.
      code_challenge_methods_supported: ["S256"],
      scopes_supported: expect.arrayContaining(["boards", "offline_access"]),
      authorization_response_iss_parameter_supported: true,
    });
  });

  test("refuses a token Board never issued", async ({ request }) => {
    const response = await postMcp(request, "board_at_never-issued", "initialize", {});

    expect(response.status()).toBe(401);
    expect(response.headers()["www-authenticate"]).toContain('error="invalid_token"');
  });

  test("lets a browser app on another origin call the MCP endpoint", async ({ request }) => {
    const origin = "https://inspector.example";
    const response = await request.fetch(MCP_URL, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization, content-type, mcp-protocol-version",
      },
    });

    expect(response.status()).toBe(204);
    const headers = response.headers();
    // Either form lets the browser through: access rides on the bearer token, never a cookie.
    expect(["*", origin]).toContain(headers["access-control-allow-origin"]);
    expect(headers["access-control-allow-methods"]).toContain("POST");
    const allowed = (headers["access-control-allow-headers"] ?? "").toLowerCase();
    expect(allowed).toContain("authorization");
    expect(allowed).toContain("mcp-protocol-version");
  });
});
