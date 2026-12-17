import { logger } from "firebase-functions/v2";
import {
  onDocumentDeleted,
  type FirestoreEvent,
  type QueryDocumentSnapshot,
} from "firebase-functions/v2/firestore";
import type { Firestore } from "firebase-admin/firestore";
import { getDb } from "../firebase";

/** Well under Firestore's 500 writes in one batch. */
const BATCH_SIZE = 400;

export type CleanupOrganizationDeps = { db: Firestore };

/**
 * Deletes every document in `collection` that belongs to the organization,
 * a batch at a time. Each one's own cleanup trigger then removes what's
 * stored under it: a board's lists and tasks, an office's rooms.
 */
async function deleteOwned(db: Firestore, collection: string, orgId: string): Promise<number> {
  const snapshot = await db.collection(collection).where("orgId", "==", orgId).get();
  for (let i = 0; i < snapshot.docs.length; i += BATCH_SIZE) {
    const batch = db.batch();
    for (const doc of snapshot.docs.slice(i, i + BATCH_SIZE)) batch.delete(doc.ref);
    await batch.commit();
  }
  return snapshot.docs.length;
}

/**
 * Cascades cleanup when an organization is deleted. The client deletes only
 * the organization document (an owner-only write, with a tombstone that
 * retires its id); its boards, offices, members, roles and invitations are
 * removed here with the Admin SDK. Errors propagate so the trigger retries
 * rather than leaving boards behind that no one can reach.
 */
export async function runCleanupDeletedOrganization(
  event: FirestoreEvent<QueryDocumentSnapshot | undefined, { orgId: string }>,
  deps?: Partial<CleanupOrganizationDeps>,
): Promise<void> {
  const db = deps?.db ?? getDb();
  const { orgId } = event.params;

  logger.info("Organization cleanup started", { orgId });
  const boards = await deleteOwned(db, "boards", orgId);
  const offices = await deleteOwned(db, "offices", orgId);
  await db.recursiveDelete(db.collection("organizations").doc(orgId));
  logger.info("Organization cleanup finished", { orgId, boards, offices });
}

export const cleanupDeletedOrganization = onDocumentDeleted(
  { document: "organizations/{orgId}", region: "us-central1", retry: true },
  runCleanupDeletedOrganization,
);
