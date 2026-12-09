import { LINKABLE_CALENDAR_ACCESS, type RoomCalendarLink } from "@blotch/model";
import { RoomsError } from "../rooms/errors";
import { officeRef, roomRef, type RoomDoc } from "../rooms/room-data";
import { officeCalendars, type GoogleDeps } from "./oauth";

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
