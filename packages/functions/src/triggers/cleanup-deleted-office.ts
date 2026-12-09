import { logger } from "firebase-functions/v2";
import {
  onDocumentDeleted,
  type FirestoreEvent,
  type QueryDocumentSnapshot,
} from "firebase-functions/v2/firestore";
import type { Firestore } from "firebase-admin/firestore";
import { getDb } from "../firebase";
import { deleteDisplayKeys } from "../rooms/display-keys";
import { deleteFrameHooks } from "../rooms/frame-hooks";

export type CleanupOfficeDeps = {
  db: Firestore;
};

/**
 * Cascades cleanup when an office is deleted. The client only deletes the
 * office document (an owner-only write); its rooms, and everything later
 * stored under them, are removed here with the Admin SDK. Errors propagate so
 * the trigger retries rather than leaving orphaned rooms behind.
 */
export async function runCleanupDeletedOffice(
  event: FirestoreEvent<QueryDocumentSnapshot | undefined, { officeId: string }>,
  deps?: Partial<CleanupOfficeDeps>,
): Promise<void> {
  const db = deps?.db ?? getDb();
  const { officeId } = event.params;

  logger.info("Office cleanup started", { officeId });
  await db.recursiveDelete(db.collection("offices").doc(officeId));
  // Display keys and push addresses sit outside the office, keyed by hashes.
  await deleteDisplayKeys(db, { officeId });
  await deleteFrameHooks(db, { officeId });
  logger.info("Office cleanup finished", { officeId });
}

export const cleanupDeletedOffice = onDocumentDeleted(
  { document: "offices/{officeId}", region: "us-central1", retry: true },
  runCleanupDeletedOffice,
);
