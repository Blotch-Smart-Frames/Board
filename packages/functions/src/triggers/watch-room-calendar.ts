import { logger } from "firebase-functions/v2";
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import type { DocumentSnapshot } from "firebase-admin/firestore";
import { GOOGLE_OAUTH_CLIENT_SECRET, ROOMS_TOKEN_KEY } from "../google/config";
import { resolveGoogleDeps } from "../google/deps";
import { releaseBoardEvents } from "../google/mirror";
import type { GoogleDeps } from "../google/oauth";
import { calendarSyncRef, removeGoogleBookings, type CalendarSyncDoc } from "../google/sync";
import { startWatch, stopWatch } from "../google/watch";
import { roomRef, type RoomDoc } from "../rooms/room-data";
import { createEnqueueSync, type EnqueueSync, type RoomRef } from "../rooms/room-task-queue";

export type WatchRoomCalendarDeps = GoogleDeps & { enqueueSync: EnqueueSync };

let defaultEnqueue: EnqueueSync | undefined;

/**
 * Follows a room's calendar link. When it changes, the old calendar's
 * channel closes, its meetings leave the room, and the room's Board bookings
 * leave it; a newly linked calendar gets a channel, so Google says when it
 * changes, and a first sync, which puts the Board bookings on it.
 */
export async function runWatchRoomCalendar(
  params: RoomRef,
  before: RoomDoc | undefined,
  after: RoomDoc | undefined,
  deps?: Partial<WatchRoomCalendarDeps>,
): Promise<void> {
  const was = before?.calendar?.id ?? null;
  const calendarId = after?.calendar?.id ?? null;
  if (was === calendarId) return;
  const google = resolveGoogleDeps(deps);
  const room = { officeId: params.officeId, roomId: params.roomId };
  const now = google.now();
  const ref = calendarSyncRef(google.db, room);
  const current = roomRef(google.db, room.officeId, room.roomId);
  const stillLinked = (snap: DocumentSnapshot) =>
    ((snap.data() as RoomDoc | undefined)?.calendar?.id ?? null) === calendarId;
  // Changes can arrive out of order. One the room has moved on from leaves the work to the newer one.
  if (!stillLinked(await current.get())) return;

  // Takes the room's sync state over before closing anything, and closes only the channel it
  // replaced: a change the room moves on from meanwhile can't close the newer calendar's.
  const replaced = await google.db.runTransaction(async (tx) => {
    if (!stillLinked(await tx.get(current))) return undefined;
    const state = (await tx.get(ref)).data() as CalendarSyncDoc | undefined;
    if (!calendarId) tx.delete(ref);
    else tx.set(ref, { ...room, calendarId, channel: null, leaseUntil: 0, dirty: false } satisfies CalendarSyncDoc);
    return state?.channel ?? null;
  });
  if (replaced === undefined) return;
  if (replaced) await stopWatch(google, room.officeId, replaced);
  // Whatever calendar they came from, even one a skipped change left: the room uses only this one now.
  // Each write checks the room still does, or leaves the rest to the newer change.
  // A deleted room's bookings go with it (see cleanupDeletedRoom).
  const removed = after ? await removeGoogleBookings(google.db, room, now, calendarId) : 0;
  const released = after ? await releaseBoardEvents(google, room, calendarId, now) : 0;
  if (!calendarId) {
    logger.info("Room calendar unlinked", { ...room, removed, released });
    return;
  }

  try {
    await startWatch(google, room, calendarId);
  } catch (error) {
    // The half-hourly reconcile opens one later, and syncs meanwhile.
    logger.warn("Couldn't watch a room's calendar for changes", { ...room, error });
  }
  await (deps?.enqueueSync ?? (defaultEnqueue ??= createEnqueueSync()))(room, now);
  logger.info("Room calendar linked", { ...room, removed, released });
}

export const watchRoomCalendar = onDocumentWritten(
  {
    document: "offices/{officeId}/rooms/{roomId}",
    region: "us-central1",
    secrets: [GOOGLE_OAUTH_CLIENT_SECRET, ROOMS_TOKEN_KEY],
  },
  (event) =>
    runWatchRoomCalendar(
      event.params,
      event.data?.before.data() as RoomDoc | undefined,
      event.data?.after.data() as RoomDoc | undefined,
    ),
);
