import { getDb } from "../firebase";
import { APP_URL, createMcpConfig } from "../mcp/config";
import { googleOAuthConfig } from "./config";
import type { GoogleDeps } from "./oauth";

/**
 * What the background Google functions run with, filled in from the params
 * and secrets bound to them. Call only from functions bound to
 * GOOGLE_OAUTH_CLIENT_SECRET and ROOMS_TOKEN_KEY.
 */
export function resolveGoogleDeps(deps?: Partial<GoogleDeps>): GoogleDeps {
  return {
    db: deps?.db ?? getDb(),
    fetch: deps?.fetch ?? fetch,
    now: deps?.now ?? Date.now,
    config: deps?.config ?? googleOAuthConfig(createMcpConfig(APP_URL.value()).appUrl),
  };
}
