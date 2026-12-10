import { logger } from "firebase-functions/v2";
import { LINKABLE_CALENDAR_ACCESS, type RoomCalendarLink } from "@blotch/model";
import { RoomsError } from "../rooms/errors";
import { officeRef, roomRef, type RoomDoc } from "../rooms/room-data";
import { forgetGoogleConnection, officeCalendars, type GoogleDeps } from "./oauth";
import { CALENDAR_SYNC, type CalendarSyncDoc } from "./sync";
import { stopWatch } from "./watch";

type RoomInput = { officeId: string; roomId: string };

/**
 * Links a room to one of the connected account's calendars. A calendar can
 * belong to one room in the office, and only one Board can read events from.
 */
export async function linkRoomCalendar(
  deps: GoogleDeps,
  { officeId, roomId, calendarId }: RoomInput & { calendarId: string },
): Promise<RoomCalendarLink> {
  const rooms = (await officeRef(deps.db, officeId).collection("rooms").get()).docs;
  const room = rooms.find((doc) => doc.id === roomId);
  if (!room) throw new RoomsError("not-found", "Room not found.");
  const other = rooms.find(
    (doc) => doc.id !== roomId && (doc.data() as RoomDoc).calendar?.id === calendarId,
  );
  if (other) {
    throw new RoomsError("failed-precondition", `"${(other.data() as RoomDoc).name}" already uses that calendar.`);
  }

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
  await room.ref.update({ calendar: link });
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
  const rooms = await officeRef(deps.db, officeId).collection("rooms").get();
  const linked = rooms.docs.filter((doc) => (doc.data() as RoomDoc).calendar);
  // An office has tens of rooms, well inside one batch.
  const batch = deps.db.batch();
  for (const room of linked) batch.update(room.ref, { calendar: null });
  batch.update(officeRef(deps.db, officeId), { google: null });
  await batch.commit();
  await forgetGoogleConnection({ ...deps, tokenKey: deps.config.tokenKey }, officeId);
  logger.info("Google account disconnected", { officeId, unlinked: linked.length });
}
