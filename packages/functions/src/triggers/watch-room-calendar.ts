import { logger } from "firebase-functions/v2";
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { GOOGLE_OAUTH_CLIENT_SECRET, ROOMS_TOKEN_KEY } from "../google/config";
import { resolveGoogleDeps } from "../google/deps";
import type { GoogleDeps } from "../google/oauth";
import { calendarSyncRef, removeGoogleBookings, type CalendarSyncDoc } from "../google/sync";
import { startWatch, stopWatch } from "../google/watch";
import type { RoomDoc } from "../rooms/room-data";
import { createEnqueueSync, type EnqueueSync, type RoomRef } from "../rooms/room-task-queue";

export type WatchRoomCalendarDeps = GoogleDeps & { enqueueSync: EnqueueSync };

let defaultEnqueue: EnqueueSync | undefined;

/**
 * Follows a room's calendar link. When it changes, the old calendar's
 * channel closes and its meetings leave the room; a newly linked calendar
 * gets a channel, so Google says when it changes, and a first sync.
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

  const state = (await ref.get()).data() as CalendarSyncDoc | undefined;
  if (state?.channel) await stopWatch(google, room.officeId, state.channel);
  // A deleted room's bookings go with it (see cleanupDeletedRoom).
  const removed = was && after ? await removeGoogleBookings(google.db, room, now) : 0;
  if (!calendarId) {
    if (state) await ref.delete();
    logger.info("Room calendar unlinked", { ...room, removed });
    return;
  }

  await ref.set({ ...room, calendarId, channel: null, leaseUntil: 0, dirty: false } satisfies CalendarSyncDoc);
  try {
    await startWatch(google, room, calendarId);
  } catch (error) {
    // The half-hourly reconcile opens one later, and syncs meanwhile.
    logger.warn("Couldn't watch a room's calendar for changes", { ...room, error });
  }
  await (deps?.enqueueSync ?? (defaultEnqueue ??= createEnqueueSync()))(room, now);
  logger.info("Room calendar linked", { ...room, removed });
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
