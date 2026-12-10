import { logger } from "firebase-functions/v2";
import { onRequest } from "firebase-functions/v2/https";
import { getBucket, getDb } from "../firebase";
import { createMcpApp, type McpApp } from "../mcp/app";
import { APP_URL, createMcpConfig } from "../mcp/config";
import { createClientResolver } from "../oauth/clients";
import { createTokenVerifier } from "../oauth/verifier";
import { sendWebResponse, toWebRequest } from "./web-adapter";

async function deleteStoragePaths(paths: string[]): Promise<void> {
  const bucket = getBucket();
  await Promise.all(
    paths.map((path) => bucket.file(path).delete({ ignoreNotFound: true })),
  );
}

// Built on first request (params like APP_URL can't be read at deploy-time
// module load) and reused while the instance stays warm, so the client
// metadata cache survives across requests.
let app: McpApp | undefined;
let origin = "";

/**
 * The remote MCP server, reached through Firebase Hosting rewrites on the app's
 * own domain (see firebase.json): `https://<app>/mcp` is the URL to add in
 * ChatGPT or Claude. Requests are stateless, so any instance can serve any
 * request.
 */
export const mcp = onRequest(
  { region: "us-central1", memory: "512MiB", timeoutSeconds: 60 },
  async (req, res) => {
    if (!app) {
      const config = createMcpConfig(APP_URL.value());
      const db = getDb();
      origin = config.appUrl;
      app = createMcpApp({
        db,
        config,
        resolveClient: createClientResolver({ db }),
        verifier: createTokenVerifier(db),
        deleteStoragePaths,
      });
      logger.info("MCP app initialized", { resource: config.resourceUrl });
    }
    await sendWebResponse(res, await app(toWebRequest(req, origin)));
  },
);
