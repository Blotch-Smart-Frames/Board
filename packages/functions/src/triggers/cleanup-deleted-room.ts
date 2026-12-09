import { logger } from "firebase-functions/v2";
import {
  onDocumentDeleted,
  type FirestoreEvent,
  type QueryDocumentSnapshot,
} from "firebase-functions/v2/firestore";
import type { Firestore } from "firebase-admin/firestore";
import { getDb } from "../firebase";
import { deleteDisplayKeys } from "../rooms/display-keys";
import { bookingsRef } from "../rooms/room-data";

export type CleanupRoomDeps = {
  db: Firestore;
};

/** Firestore caps a batch at 500 writes. */
const BATCH_SIZE = 400;

/**
 * Deletes a removed room's bookings, which sit beside the room under the
 * office rather than inside it, and its display keys. Errors propagate so the
 * trigger retries.
 */
export async function runCleanupDeletedRoom(
  event: FirestoreEvent<
    QueryDocumentSnapshot | undefined,
    { officeId: string; roomId: string }
  >,
  deps?: Partial<CleanupRoomDeps>,
): Promise<void> {
  const db = deps?.db ?? getDb();
  const { officeId, roomId } = event.params;

  let deleted = 0;
  for (;;) {
    const page = await bookingsRef(db, officeId)
      .where("roomId", "==", roomId)
      .limit(BATCH_SIZE)
      .get();
    if (page.empty) break;
    const batch = db.batch();
    for (const doc of page.docs) batch.delete(doc.ref);
    await batch.commit();
    deleted += page.size;
  }
  const keys = await deleteDisplayKeys(db, { officeId, roomId });
  logger.info("Room cleanup finished", { officeId, roomId, deleted, keys });
}

export const cleanupDeletedRoom = onDocumentDeleted(
  {
    document: "offices/{officeId}/rooms/{roomId}",
    region: "us-central1",
    retry: true,
  },
  runCleanupDeletedRoom,
);
