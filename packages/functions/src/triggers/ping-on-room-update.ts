import { onDocumentUpdated } from "firebase-functions/v2/firestore";
import type { Firestore } from "firebase-admin/firestore";
import { getDb } from "../firebase";
import { hasFrameHooks } from "../rooms/frame-hooks";
import { createEnqueuePing, type EnqueuePing } from "../rooms/room-task-queue";

export type PingOnRoomUpdateDeps = { db: Firestore; enqueue: EnqueuePing; now: () => number };

let defaultEnqueue: EnqueuePing | undefined;

/**
 * Queues a ping of the room's displays. Every booking change bumps its
 * room's `bookingSeq`, so this sees those as well as changes to the room.
 */
export async function runPingOnRoomUpdate(
  params: { officeId: string; roomId: string },
  deps?: Partial<PingOnRoomUpdateDeps>,
): Promise<void> {
  const db = deps?.db ?? getDb();
  const now = (deps?.now ?? Date.now)();
  const room = { officeId: params.officeId, roomId: params.roomId };
  if (!(await hasFrameHooks(db, room, now))) return;
  const enqueue = deps?.enqueue ?? (defaultEnqueue ??= createEnqueuePing());
  await enqueue(room, now);
}

export const pingOnRoomUpdate = onDocumentUpdated(
  { document: "offices/{officeId}/rooms/{roomId}", region: "us-central1" },
  (event) => runPingOnRoomUpdate(event.params),
);
