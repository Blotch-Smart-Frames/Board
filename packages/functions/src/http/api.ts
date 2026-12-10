import { logger } from "firebase-functions/v2";
import { onRequest } from "firebase-functions/v2/https";
import { createApiApp, type ApiApp } from "../api/app";
import { getDb } from "../firebase";
import { GOOGLE_OAUTH_CLIENT_SECRET, ROOMS_TOKEN_KEY, googleOAuthConfig } from "../google/config";
import { APP_URL, createMcpConfig } from "../mcp/config";
import { parseHookHosts } from "../rooms/hook-url";
import { createEnqueueSync } from "../rooms/room-task-queue";
import { FRAME_HOOK_HOSTS } from "../rooms/params";
import { DOOR_TOKEN_SECRET } from "../rooms/secrets";
import { sendWebResponse, toWebRequest } from "./web-adapter";

// Built on first request, when params and secrets can be read, and reused
// while the instance stays warm.
let app: ApiApp | undefined;
let origin = "";

/**
 * Board's public REST API, reached through the Firebase Hosting rewrite of
 * `/api/**` (see firebase.json). Kept apart from the `mcp` function so door
 * displays polling it scale and cold-start on their own.
 */
export const api = onRequest(
  {
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 30,
    secrets: [DOOR_TOKEN_SECRET, GOOGLE_OAUTH_CLIENT_SECRET, ROOMS_TOKEN_KEY],
  },
  async (req, res) => {
    if (!app) {
      origin = createMcpConfig(APP_URL.value()).appUrl;
      app = createApiApp({
        db: getDb(),
        appUrl: origin,
        doorSecret: DOOR_TOKEN_SECRET.value(),
        hookHosts: parseHookHosts(FRAME_HOOK_HOSTS.value()),
        google: googleOAuthConfig(origin),
        enqueueSync: createEnqueueSync(),
      });
      logger.info("API app initialized");
    }
    await sendWebResponse(res, await app(toWebRequest(req, origin)));
  },
);
