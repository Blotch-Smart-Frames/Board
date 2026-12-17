import { logger } from "firebase-functions/v2";
import {
  onDocumentDeleted,
  type FirestoreEvent,
  type QueryDocumentSnapshot,
} from "firebase-functions/v2/firestore";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { getDb } from "../firebase";

/** Well under Firestore's 500 writes in one batch. */
const BATCH_SIZE = 400;

export type OffboardMemberDeps = { db: Firestore };

type Params = { orgId: string; uid: string };

/**
 * Takes someone who leaves an organization, or is taken out of it, off its
 * boards. They come off every one of its boards shared with them, and the
 * boards they own pass to the organization's owner, so the organization's
 * work stays with it. Their boards elsewhere, and boards in the organization
 * open to everyone in it, which they simply stop seeing, are left alone.
 *
 * Only boards there when they left count: one made since can only have them
 * on it from outside the organization, shared with them after they left, and
 * keeps them.
 *
 * Nothing happens when the organization itself is being deleted, as its own
 * cleanup deletes its boards, or when they're back in it by the time this
 * runs.
 */
export async function runOffboardOrganizationMember(
  event: FirestoreEvent<QueryDocumentSnapshot | undefined, Params>,
  deps?: Partial<OffboardMemberDeps>,
): Promise<void> {
  const db = deps?.db ?? getDb();
  const { orgId, uid } = event.params;
  const orgRef = db.collection("organizations").doc(orgId);

  const [org, member] = await Promise.all([
    orgRef.get(),
    orgRef.collection("members").doc(uid).get(),
  ]);
  if (!org.exists || member.exists) return;
  const ownerId = (org.data() as { ownerId?: string }).ownerId;

  // By person, then by organization here: these use Firestore's own indexes.
  const boards = db.collection("boards");
  const [shared, owned] = await Promise.all([
    boards.where("collaborators", "array-contains", uid).get(),
    boards.where("ownerId", "==", uid).get(),
  ]);
  // Firestore's own clock dates both the removal and each board. (The
  // emulator dates events only to the second, so there a board made in the
  // second they left, before they did, keeps them too.)
  const leftAt = Date.parse(event.time);
  const inOrg = (docs: QueryDocumentSnapshot[]) =>
    docs.filter((doc) => doc.get("orgId") === orgId && doc.createTime.toMillis() <= leftAt);
  const sharedBoards = inOrg(shared.docs);
  const ownedBoards = ownerId && ownerId !== uid ? inOrg(owned.docs) : [];

  const writes = [
    ...sharedBoards.map((doc) => ({ ref: doc.ref, data: { collaborators: FieldValue.arrayRemove(uid) } })),
    ...ownedBoards.map((doc) => ({
      ref: doc.ref,
      data: { ownerId, collaborators: FieldValue.arrayRemove(ownerId), updatedAt: FieldValue.serverTimestamp() },
    })),
  ];
  for (let i = 0; i < writes.length; i += BATCH_SIZE) {
    const batch = db.batch();
    for (const { ref, data } of writes.slice(i, i + BATCH_SIZE)) batch.update(ref, data);
    await batch.commit();
  }
  logger.info("Organization member offboarded", {
    orgId,
    uid,
    boardsLeft: sharedBoards.length,
    boardsHandedOver: ownedBoards.length,
  });
}

export const offboardOrganizationMember = onDocumentDeleted(
  { document: "organizations/{orgId}/members/{uid}", region: "us-central1", retry: true },
  runOffboardOrganizationMember,
);
