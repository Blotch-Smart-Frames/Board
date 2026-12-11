---
sidebar_position: 4
---

# Authorization

Board's MCP server follows the [MCP authorization spec](https://modelcontextprotocol.io/specification/latest/basic/authorization): OAuth 2.1 with PKCE, discovered from the server's URL. Assistants such as Claude, ChatGPT, Claude Code, Cursor and VS Code do all of this on their own. This page is for building or debugging a client.

## The flow

```mermaid
sequenceDiagram
  autonumber
  participant Client as MCP client
  participant Server as Board<br/>(/mcp and /oauth)
  participant Browser as Browser<br/>(Board's connect page)
  Client->>Server: POST /mcp (no token)
  Server-->>Client: 401, WWW-Authenticate: Bearer resource_metadata=…
  Client->>Server: GET /.well-known/oauth-protected-resource/mcp
  Client->>Server: GET /.well-known/oauth-authorization-server
  opt Without a Client ID Metadata Document
    Client->>Server: POST /oauth/register
  end
  Client->>Browser: Open /oauth/authorize?…&code_challenge=…
  Browser->>Server: GET /oauth/authorize
  Server-->>Browser: Redirect to /connect
  Browser->>Browser: The person signs in, and chooses Allow
  Browser-->>Client: redirect_uri?code=…&state=…&iss=…
  Client->>Server: POST /oauth/token (code + code_verifier)
  Server-->>Client: access_token, refresh_token
  Client->>Server: POST /mcp, Authorization: Bearer board_at_…
```

## Discovery

A request to `/mcp` without a valid token gets `401` with a `WWW-Authenticate` header that points at the protected resource metadata:

```http
HTTP/2 401
WWW-Authenticate: Bearer error="invalid_token", error_description="Missing Authorization header", scope="boards", resource_metadata="https://board-by-blotch.web.app/.well-known/oauth-protected-resource/mcp"
```

**Protected resource metadata** ([RFC 9728](https://www.rfc-editor.org/rfc/rfc9728)), at `/.well-known/oauth-protected-resource/mcp`, and at `/.well-known/oauth-protected-resource` for clients that look there:

```json
{
  "resource": "https://board-by-blotch.web.app/mcp",
  "authorization_servers": ["https://board-by-blotch.web.app"],
  "scopes_supported": ["boards"],
  "resource_name": "Board"
}
```

**Authorization server metadata** ([RFC 8414](https://www.rfc-editor.org/rfc/rfc8414)), at `/.well-known/oauth-authorization-server`:

```json
{
  "issuer": "https://board-by-blotch.web.app",
  "authorization_endpoint": "https://board-by-blotch.web.app/oauth/authorize",
  "token_endpoint": "https://board-by-blotch.web.app/oauth/token",
  "registration_endpoint": "https://board-by-blotch.web.app/oauth/register",
  "revocation_endpoint": "https://board-by-blotch.web.app/oauth/revoke",
  "scopes_supported": ["boards", "offline_access"],
  "response_types_supported": ["code"],
  "response_modes_supported": ["query"],
  "grant_types_supported": ["authorization_code", "refresh_token"],
  "code_challenge_methods_supported": ["S256"],
  "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
  "revocation_endpoint_auth_methods_supported": [
    "none",
    "client_secret_post",
    "client_secret_basic"
  ],
  "client_id_metadata_document_supported": true,
  "authorization_response_iss_parameter_supported": true
}
```

## Endpoints

| Endpoint                                    | Method | Spec                                                                                         | Purpose                                 |
| ------------------------------------------- | ------ | -------------------------------------------------------------------------------------------- | --------------------------------------- |
| `/mcp`                                      | `POST` | [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/latest/basic/transports) | The MCP server. Stateless: no sessions. |
| `/.well-known/oauth-protected-resource/mcp` | `GET`  | RFC 9728                                                                                     | Protected resource metadata.            |
| `/.well-known/oauth-authorization-server`   | `GET`  | RFC 8414                                                                                     | Authorization server metadata.          |
| `/oauth/register`                           | `POST` | [RFC 7591](https://www.rfc-editor.org/rfc/rfc7591)                                           | Dynamic Client Registration.            |
| `/oauth/authorize`                          | `GET`  | OAuth 2.1                                                                                    | Starts sign-in in the browser.          |
| `/oauth/token`                              | `POST` | OAuth 2.1                                                                                    | Exchanges a code, or refreshes tokens.  |
| `/oauth/revoke`                             | `POST` | [RFC 7009](https://www.rfc-editor.org/rfc/rfc7009)                                           | Revokes a token.                        |

All are on `https://board-by-blotch.web.app`, and allow cross-origin requests.

## Identifying the client

Board takes either of the two ways the MCP spec offers.

### Client ID Metadata Documents

Use an HTTPS URL that serves the client's metadata as its `client_id`. Board fetches the document when the client first connects, and keeps it for 10 minutes. This is how Claude and ChatGPT connect.

- The URL must be `https`, have a path, and be on a named host: not `localhost` or an IP address.
- The document must be JSON, at most 64 KB, served within 5 seconds without redirects.
- Its `client_id` must be the URL itself, and it must list `redirect_uris`. `client_name` is shown on Board's connect page.
- These clients are public clients: they authenticate with PKCE alone (`token_endpoint_auth_method` `none`).

### Dynamic Client Registration

`POST /oauth/register` with the client's metadata, as JSON:

```json
{
  "client_name": "My assistant",
  "redirect_uris": ["http://127.0.0.1/callback"],
  "token_endpoint_auth_method": "none",
  "grant_types": ["authorization_code", "refresh_token"]
}
```

- `redirect_uris` is required: up to 10 URIs, each up to 2,000 characters, with no fragment. They must be `https`, `http` on `localhost`, `127.0.0.1` or `[::1]`, or a private-use scheme such as `com.example.app:/callback`.
- `token_endpoint_auth_method` is `none` for a public client, or `client_secret_post` or `client_secret_basic` for a confidential one, which gets a `client_secret`. It defaults to `client_secret_basic`, as RFC 7591 says.
- `client_name` is optional, up to 200 characters, and shown on Board's connect page.

Board answers `201` with the registration, including the `client_id` (starting `client_`) to use from then on.

## Authorization request

Send the person's browser to `/oauth/authorize` with:

| Parameter               | Required    | Value                                                                                                                   |
| ----------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------- |
| `response_type`         | Yes         | `code`                                                                                                                  |
| `client_id`             | Yes         | The registered `client_id`, or the metadata document's URL.                                                             |
| `redirect_uri`          | Usually     | One of the client's redirect URIs. It can be left out only when the client has exactly one.                             |
| `code_challenge`        | Yes         | The PKCE challenge.                                                                                                     |
| `code_challenge_method` | Yes         | `S256`. Plain challenges are refused.                                                                                   |
| `state`                 | Recommended | Returned unchanged.                                                                                                     |
| `scope`                 | No          | `boards`, and `offline_access` if you like. Every grant gets `boards`. Unknown scopes are ignored.                      |
| `resource`              | Recommended | `https://board-by-blotch.web.app/mcp` ([RFC 8707](https://www.rfc-editor.org/rfc/rfc8707)). Any other value is refused. |

`redirect_uri` must match a registered URI exactly, except that loopback `http` URIs match on any port, as native apps need ([RFC 8252](https://www.rfc-editor.org/rfc/rfc8252#section-7.3)).

Board sends the browser on to its connect page, where the person signs in to Board and chooses **Allow** or **Cancel**. The request lasts 10 minutes. Then the browser returns to `redirect_uri` with `code`, `state` and `iss`, or with `error`, `error_description`, `state` and `iss`. `iss` ([RFC 9207](https://www.rfc-editor.org/rfc/rfc9207)) is always `https://board-by-blotch.web.app`: check it.

A problem with `client_id` or `redirect_uri` is shown on a page in the browser rather than sent to the client, since Board can't be sure where to send it.

## Tokens

Exchange the code at `/oauth/token` within 5 minutes, as `application/x-www-form-urlencoded`:

```bash
curl https://board-by-blotch.web.app/oauth/token \
  -d grant_type=authorization_code \
  -d code="$CODE" \
  -d code_verifier="$VERIFIER" \
  -d redirect_uri="$REDIRECT_URI" \
  -d client_id="$CLIENT_ID" \
  -d resource=https://board-by-blotch.web.app/mcp
```

```json
{
  "access_token": "board_at_…",
  "token_type": "Bearer",
  "expires_in": 3600,
  "refresh_token": "board_rt_…",
  "scope": "boards"
}
```

|               | Lasts     | Notes                                                                                                      |
| ------------- | --------- | ---------------------------------------------------------------------------------------------------------- |
| Code          | 5 minutes | Works once. A failed PKCE check uses it up too.                                                            |
| Access token  | An hour   | Send it to `/mcp` as `Authorization: Bearer`. It's only for `https://board-by-blotch.web.app/mcp`.         |
| Refresh token | 90 days   | Always issued. Each use returns a new access token and a new refresh token, and the old one stops working. |

To refresh, `POST /oauth/token` with `grant_type=refresh_token`, `refresh_token`, and `client_id` (and the secret, for a confidential client). A `scope` narrower than the grant's is allowed; a wider one is refused.

Tokens are opaque: don't parse them. Board keeps only a hash of each.

## Revocation

`POST /oauth/revoke` with `token` (and `client_id`, plus the secret for a confidential client):

- Revoking a **refresh token** ends the whole connection: every token issued under the grant stops working.
- Revoking an **access token** ends just that token.

As RFC 7009 says, an unknown token still gets `200`.

## Calling tools

With an access token, `/mcp` is an ordinary MCP server over Streamable HTTP. It's stateless, so there's no session to start or resume: each request stands alone.

Every tool runs as the person who approved the connection, with the access they have in Board. Tools that fail for a reason the person can fix, such as a full list or a room that's taken, return a result with `isError: true` and a plain-language message the model can act on. Every result also comes as `structuredContent`, with the same JSON as text for clients that read only text.
