import type { Firestore } from "firebase-admin/firestore";
import type { Booking, Office, OrgPermission, Room } from "@blotch/model";
import { orgPermissions } from "../util/org-access";
import { RoomsError } from "./errors";

/** Stored document shapes: the model types without the id, which is the doc id. */
export type OfficeDoc = Omit<Office, "id">;
/** `bookingSeq` counts booking changes, so displays can tell when to refresh. */
export type RoomDoc = Omit<Room, "id"> & { bookingSeq?: number };
export type BookingDoc = Omit<Booking, "id">;

export const officeRef = (db: Firestore, officeId: string) =>
  db.collection("offices").doc(officeId);

export const roomRef = (db: Firestore, officeId: string, roomId: string) =>
  officeRef(db, officeId).collection("rooms").doc(roomId);

export const bookingsRef = (db: Firestore, officeId: string) =>
  officeRef(db, officeId).collection("bookings");

/**
 * The office, and what `uid`'s role in its organization lets them do there.
 * Someone outside the organization gets the same "not found" as a missing
 * office, so ids can't be probed.
 */
export async function requireMembership(
  db: Firestore,
  officeId: string,
  uid: string,
): Promise<{ office: OfficeDoc; permissions: ReadonlySet<OrgPermission> }> {
  const office = (await officeRef(db, officeId).get()).data() as OfficeDoc | undefined;
  const permissions = office ? await orgPermissions(db, office.orgId, uid) : null;
  if (!office || !permissions) {
    throw new RoomsError("not-found", "Office not found, or you're not in its organization.");
  }
  return { office, permissions };
}

/** Throws unless `uid`'s role allows `permission`, saying what it would take. */
export function requirePermission(
  permissions: ReadonlySet<OrgPermission>,
  permission: OrgPermission,
  message: string,
): void {
  if (!permissions.has(permission)) throw new RoomsError("permission-denied", message);
}

/**
 * Deletes a top-level collection's documents for a whole office, or one room
 * in it, by their `officeId` and `roomId` fields. Returns how many went.
 */
export async function deleteRoomScoped(
  db: Firestore,
  collection: string,
  scope: { officeId: string; roomId?: string },
): Promise<number> {
  let query = db.collection(collection).where("officeId", "==", scope.officeId);
  if (scope.roomId) query = query.where("roomId", "==", scope.roomId);
  const snapshot = await query.get();
  for (let i = 0; i < snapshot.docs.length; i += 400) {
    const batch = db.batch();
    for (const doc of snapshot.docs.slice(i, i + 400)) batch.delete(doc.ref);
    await batch.commit();
  }
  return snapshot.size;
}
