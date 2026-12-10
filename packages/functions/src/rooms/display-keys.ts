import { randomBytes } from "node:crypto";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import {
  DISPLAY_KEY_PREFIX,
  MAX_DISPLAY_KEYS,
  type CreateDisplayKeyResult,
  type RoomDisplayKey,
} from "@blotch/model";
import { generateSecret, hashSecret } from "../oauth/store";
import { RoomsError } from "./errors";
import { roomRef, type RoomDoc } from "./room-data";

/**
 * `roomKeys/{sha256(key)}`: which room a display key reads. Only the functions
 * touch this collection; the key itself is never stored, and the room keeps
 * only each key's label and last four characters.
 */
export const ROOM_KEYS = "roomKeys";

export type RoomKeyDoc = {
  officeId: string;
  roomId: string;
  keyId: string;
  createdAt: Timestamp;
  lastUsedAt: Timestamp | null;
};


/** Creates a display key for the room. The key is returned once, here. */
export async function createDisplayKey(
  db: Firestore,
  input: { officeId: string; roomId: string; label: string },
  now: number,
): Promise<CreateDisplayKeyResult> {
  const key = generateSecret(DISPLAY_KEY_PREFIX);
  const keyId = randomBytes(6).toString("hex");
  const room = roomRef(db, input.officeId, input.roomId);
  await db.runTransaction(async (tx) => {
    const data = (await tx.get(room)).data() as RoomDoc | undefined;
    if (!data) throw new RoomsError("not-found", "Room not found.");
    const keys = data.displayKeys ?? [];
    if (keys.length >= MAX_DISPLAY_KEYS) {
      throw new RoomsError(
        "failed-precondition",
        `A room can have at most ${MAX_DISPLAY_KEYS} display keys. Revoke one first.`,
      );
    }
    const createdAt = Timestamp.fromMillis(now);
    const entry: RoomDisplayKey = { id: keyId, label: input.label, last4: key.slice(-4), createdAt };
    tx.create(db.collection(ROOM_KEYS).doc(hashSecret(key)), {
      officeId: input.officeId,
      roomId: input.roomId,
      keyId,
      createdAt,
      lastUsedAt: null,
    } satisfies RoomKeyDoc);
    tx.update(room, { displayKeys: [...keys, entry] });
  });
  return { keyId, key };
}

/** Stops a display key working, straight away. */
export async function revokeDisplayKey(
  db: Firestore,
  input: { officeId: string; roomId: string; keyId: string },
): Promise<void> {
  const matches = await db
    .collection(ROOM_KEYS)
    .where("officeId", "==", input.officeId)
    .where("roomId", "==", input.roomId)
    .where("keyId", "==", input.keyId)
    .get();
  const room = roomRef(db, input.officeId, input.roomId);
  await db.runTransaction(async (tx) => {
    const data = (await tx.get(room)).data() as RoomDoc | undefined;
    const keys = data?.displayKeys ?? [];
    if (!keys.some((key) => key.id === input.keyId) && matches.empty) {
      throw new RoomsError("not-found", "That display key no longer exists.");
    }
    for (const doc of matches.docs) tx.delete(doc.ref);
    if (data) tx.update(room, { displayKeys: keys.filter((key) => key.id !== input.keyId) });
  });
}

/** The room a key reads, or null if it isn't a live key. */
export async function resolveDisplayKey(
  db: Firestore,
  key: string,
): Promise<{ id: string; data: RoomKeyDoc } | null> {
  if (!key.startsWith(DISPLAY_KEY_PREFIX)) return null;
  const snap = await db.collection(ROOM_KEYS).doc(hashSecret(key)).get();
  return snap.exists ? { id: snap.id, data: snap.data() as RoomKeyDoc } : null;
}

/** Deletes the keys of a whole office, or of one room in it. */
export async function deleteDisplayKeys(
  db: Firestore,
  scope: { officeId: string; roomId?: string },
): Promise<number> {
  let query = db.collection(ROOM_KEYS).where("officeId", "==", scope.officeId);
  if (scope.roomId) query = query.where("roomId", "==", scope.roomId);
  const snapshot = await query.get();
  // Rooms hold at most MAX_DISPLAY_KEYS, so even a large office fits a few batches.
  for (let i = 0; i < snapshot.docs.length; i += 400) {
    const batch = db.batch();
    for (const doc of snapshot.docs.slice(i, i + 400)) batch.delete(doc.ref);
    await batch.commit();
  }
  return snapshot.size;
}
