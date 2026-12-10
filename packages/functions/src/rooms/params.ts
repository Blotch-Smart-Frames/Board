import { defineString } from "firebase-functions/params";

/**
 * Hosts whose push addresses door displays may register, comma-separated.
 * Board calls these when a room changes, so keep it to push servers.
 */
export const FRAME_HOOK_HOSTS = defineString("FRAME_HOOK_HOSTS", {
  default: "live.blotch.app",
});
