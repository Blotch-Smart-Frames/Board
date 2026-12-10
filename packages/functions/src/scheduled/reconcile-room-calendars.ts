import { logger } from "firebase-functions/v2";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { GOOGLE_OAUTH_CLIENT_SECRET, ROOMS_TOKEN_KEY } from "../google/config";
import { resolveGoogleDeps } from "../google/deps";
import type { GoogleDeps } from "../google/oauth";
import { CALENDAR_SYNC, type CalendarSyncDoc } from "../google/sync";
import { renewWatch } from "../google/watch";
import { officeRef, type OfficeDoc } from "../rooms/room-data";
import { createEnqueueSync, type EnqueueSync } from "../rooms/room-task-queue";

export type ReconcileDeps = GoogleDeps & { enqueueSync: EnqueueSync };

/**
 * Keeps every linked room in step even when Google's notifications don't
 * arrive: renews push channels before they lapse, and queues a sync of each
 * room. Rooms of offices whose account needs connecting again wait for that.
 */
export async function runReconcileRoomCalendars(deps?: Partial<ReconcileDeps>): Promise<void> {
  const google = resolveGoogleDeps(deps);
  const enqueueSync = deps?.enqueueSync ?? createEnqueueSync();
  const states = (await google.db.collection(CALENDAR_SYNC).get()).docs.map(
    (doc) => doc.data() as CalendarSyncDoc,
  );
  const connected = new Map<string, Promise<boolean>>();
  const isConnected = (officeId: string) => {
    if (!connected.has(officeId)) {
      connected.set(
        officeId,
        officeRef(google.db, officeId)
          .get()
          .then((snap) => (snap.data() as OfficeDoc | undefined)?.google?.status === "connected"),
      );
    }
    return connected.get(officeId) as Promise<boolean>;
  };

  let queued = 0;
  let renewed = 0;
  for (const state of states) {
    const room = { officeId: state.officeId, roomId: state.roomId };
    if (!(await isConnected(room.officeId))) continue;
    try {
      if (await renewWatch(google, state)) renewed += 1;
    } catch (error) {
      logger.warn("Couldn't renew a room's calendar channel", { ...room, error });
    }
    await enqueueSync(room, google.now());
    queued += 1;
  }
  logger.info("Room calendars reconciled", { rooms: states.length, queued, renewed });
}

export const reconcileRoomCalendars = onSchedule(
  {
    schedule: "every 30 minutes",
    timeZone: "UTC",
    region: "us-central1",
    // The next run comes soon enough.
    retryCount: 0,
    timeoutSeconds: 300,
    secrets: [GOOGLE_OAUTH_CLIENT_SECRET, ROOMS_TOKEN_KEY],
  },
  () => runReconcileRoomCalendars(),
);
