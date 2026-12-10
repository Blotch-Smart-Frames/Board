import { logger } from "firebase-functions/v2";
import { LINKABLE_CALENDAR_ACCESS, type RoomCalendarLink } from "@blotch/model";
import type { QueryDocumentSnapshot } from "firebase-admin/firestore";
import { RoomsError } from "../rooms/errors";
import { officeRef, roomRef, type OfficeDoc, type RoomDoc } from "../rooms/room-data";
import {
  connectionRef,
  officeCalendars,
  revokeUnlessShared,
  type GoogleConnectionDoc,
  type GoogleDeps,
} from "./oauth";
import { CALENDAR_SYNC, type CalendarSyncDoc } from "./sync";
import { stopWatch } from "./watch";

type RoomInput = { officeId: string; roomId: string };

/** The room among the office's `rooms`, as long as no other room uses `calendarId`. */
function roomFree(rooms: QueryDocumentSnapshot[], roomId: string, calendarId: string): QueryDocumentSnapshot {
  const room = rooms.find((doc) => doc.id === roomId);
  if (!room) throw new RoomsError("not-found", "Room not found.");
  const other = rooms.find(
    (doc) => doc.id !== roomId && (doc.data() as RoomDoc).calendar?.id === calendarId,
  );
  if (other) {
    throw new RoomsError("failed-precondition", `"${(other.data() as RoomDoc).name}" already uses that calendar.`);
  }
  return room;
}

/**
 * Links a room to one of the connected account's calendars. A calendar can
 * belong to one room in the office, and only one Board can read events from.
 */
export async function linkRoomCalendar(
  deps: GoogleDeps,
  { officeId, roomId, calendarId }: RoomInput & { calendarId: string },
): Promise<RoomCalendarLink> {
  const office = officeRef(deps.db, officeId);
  roomFree((await office.collection("rooms").get()).docs, roomId, calendarId);
  // The account the calendars are about to be read from, read first so a
  // switch to another while Google is asked shows up as a change.
  const account = ((await office.get()).data() as OfficeDoc | undefined)?.google?.email;

  const calendar = (await officeCalendars(deps, officeId)).find(({ id }) => id === calendarId);
  if (!calendar) {
    throw new RoomsError("not-found", "The connected Google account can't see that calendar.");
  }
  if (!LINKABLE_CALENDAR_ACCESS.includes(calendar.access)) {
    throw new RoomsError(
      "failed-precondition",
      "Board can only see when that calendar is busy. Share it with the connected account so it can see event details.",
    );
  }
  const link: RoomCalendarLink = { id: calendar.id, name: calendar.name, access: calendar.access };
  // Asking Google takes a while, so check again with the write: another room
  // may have taken the calendar, or the office disconnected Google or
  // connected another account, meanwhile.
  await deps.db.runTransaction(async (tx) => {
    const google = ((await tx.get(office)).data() as OfficeDoc | undefined)?.google;
    const rooms = (await tx.get(office.collection("rooms"))).docs;
    if (!google) throw new RoomsError("failed-precondition", "Connect a Google account first.");
    if (google.email !== account) {
      throw new RoomsError(
        "failed-precondition",
        "The office connected another Google account meanwhile. Choose the calendar again.",
      );
    }
    tx.update(roomFree(rooms, roomId, calendarId).ref, { calendar: link });
  });
  return link;
}

export async function unlinkRoomCalendar(deps: Pick<GoogleDeps, "db">, { officeId, roomId }: RoomInput) {
  const ref = roomRef(deps.db, officeId, roomId);
  if (!(await ref.get()).exists) throw new RoomsError("not-found", "Room not found.");
  await ref.update({ calendar: null });
}

/**
 * Disconnects the office's Google account: closes the rooms' push channels
 * while Board can still reach Google, unlinks every room's calendar, clears
 * the office's connection, and revokes Board's access.
 */
export async function disconnectGoogle(deps: GoogleDeps, officeId: string): Promise<void> {
  const syncs = await deps.db.collection(CALENDAR_SYNC).where("officeId", "==", officeId).get();
  for (const doc of syncs.docs) {
    const { channel } = doc.data() as CalendarSyncDoc;
    if (channel) await stopWatch(deps, officeId, channel);
    await doc.ref.delete();
  }
  const office = officeRef(deps.db, officeId);
  const ref = connectionRef(deps.db, officeId);
  // One transaction, so the credential deleted is the one the office showed:
  // an account connected at the same moment is either cleared with it or
  // connected after, never left on the office without its credential.
  const { connection, unlinked } = await deps.db.runTransaction(async (tx) => {
    const rooms = await tx.get(office.collection("rooms"));
    const connection = (await tx.get(ref)).data() as GoogleConnectionDoc | undefined;
    // An office has tens of rooms, well inside one transaction.
    const linked = rooms.docs.filter((doc) => (doc.data() as RoomDoc).calendar);
    for (const room of linked) tx.update(room.ref, { calendar: null });
    tx.update(office, { google: null });
    tx.delete(ref);
    return { connection, unlinked: linked.length };
  });
  if (connection) await revokeUnlessShared({ ...deps, tokenKey: deps.config.tokenKey }, connection);
  logger.info("Google account disconnected", { officeId, unlinked });
}
