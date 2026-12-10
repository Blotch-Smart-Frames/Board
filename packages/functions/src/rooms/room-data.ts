import type { Firestore } from "firebase-admin/firestore";
import {
  officeRoleOf,
  type Booking,
  type Office,
  type OfficeRole,
  type Room,
} from "@blotch/model";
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
 * The office and `uid`'s role in it. Someone outside the office gets the same
 * "not found" as a missing office, so ids can't be probed.
 */
export async function requireMembership(
  db: Firestore,
  officeId: string,
  uid: string,
): Promise<{ office: OfficeDoc; role: OfficeRole }> {
  const office = (await officeRef(db, officeId).get()).data() as OfficeDoc | undefined;
  const role = office ? officeRoleOf(office, uid) : null;
  if (!office || !role) {
    throw new RoomsError("not-found", "Office not found, or you're not one of its members.");
  }
  return { office, role };
}
