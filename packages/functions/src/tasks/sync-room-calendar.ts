import { logger } from "firebase-functions/v2";
import { onTaskDispatched, type Request } from "firebase-functions/v2/tasks";
import { GoogleApiError } from "../google/calendar-client";
import { GOOGLE_OAUTH_CLIENT_SECRET, ROOMS_TOKEN_KEY } from "../google/config";
import { resolveGoogleDeps } from "../google/deps";
import type { GoogleDeps } from "../google/oauth";
import { runCalendarSync } from "../google/sync";
import { RoomsError } from "../rooms/errors";
import { createEnqueueSync, type EnqueueSync, type RoomRef } from "../rooms/room-task-queue";

const RATE_LIMITED = new Set(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded"]);

/**
 * Whether trying again later could work: Google was busy, rationing
 * requests or briefly down, or the request never got an answer. Not when
 * the account needs connecting again, or Google refused for good.
 */
export function worthRetrying(error: unknown): boolean {
  if (error instanceof RoomsError) return false;
  if (error instanceof GoogleApiError) {
    return error.status === 429 || error.status >= 500 || RATE_LIMITED.has(error.reason ?? "");
  }
  return true;
}

let enqueueSync: EnqueueSync | undefined;

export async function runSyncRoomCalendar(request: Request<RoomRef>, deps?: Partial<GoogleDeps>) {
  const room = { officeId: request.data.officeId, roomId: request.data.roomId };
  try {
    const google = resolveGoogleDeps(deps);
    const result = await runCalendarSync(google, room);
    if (result.outcome !== "synced") return;
    if (Object.values(result.counts).some(Boolean)) logger.info("Room calendar synced", { ...room, ...result.counts });
    // Changes came in too late for this sync's last round: another picks them up.
    if (result.more) await (enqueueSync ??= createEnqueueSync())(room, google.now());
  } catch (error) {
    if (worthRetrying(error)) throw error;
    logger.warn("Couldn't sync a room's calendar", { ...room, error });
  }
}

/**
 * Syncs a room with its Google calendar. Queued when Google says the
 * calendar changed, when a room is linked, and by `reconcileRoomCalendars`
 * (see `createEnqueueSync`).
 */
export const syncRoomCalendar = onTaskDispatched<RoomRef>(
  {
    region: "us-central1",
    retryConfig: { maxAttempts: 4, minBackoffSeconds: 30, maxBackoffSeconds: 600 },
    // The rooms of an office share one Google account's quota.
    rateLimits: { maxConcurrentDispatches: 10 },
    memory: "256MiB",
    secrets: [GOOGLE_OAUTH_CLIENT_SECRET, ROOMS_TOKEN_KEY],
  },
  (request) => runSyncRoomCalendar(request),
);
