import { onTaskDispatched, type Request } from "firebase-functions/v2/tasks";
import type { Firestore } from "firebase-admin/firestore";
import { getDb } from "../firebase";
import { pingRoomHooks } from "../rooms/frame-hooks";
import type { RoomRef } from "../rooms/room-task-queue";

export type PingDeps = { db: Firestore; fetch: typeof fetch; now: () => number };

export async function runPingFrameHooks(request: Request<RoomRef>, deps?: Partial<PingDeps>) {
  await pingRoomHooks(
    {
      db: deps?.db ?? getDb(),
      fetch: deps?.fetch ?? fetch,
      now: deps?.now ?? Date.now,
    },
    { officeId: request.data.officeId, roomId: request.data.roomId },
  );
}

/**
 * Tells the displays showing a room to fetch again. Queued by
 * `pingOnRoomUpdate` and `roomsMinuteTick` (see `createEnqueuePing`).
 */
export const pingFrameHooks = onTaskDispatched<RoomRef>(
  {
    region: "us-central1",
    // A late ping is no use: the display fetches on its own schedule anyway.
    retryConfig: { maxAttempts: 1 },
    rateLimits: { maxConcurrentDispatches: 20 },
    memory: "256MiB",
  },
  (request) => runPingFrameHooks(request),
);
