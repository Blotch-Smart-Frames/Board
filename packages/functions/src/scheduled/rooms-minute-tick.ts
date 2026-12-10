import { logger } from "firebase-functions/v2";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";
import { getDb } from "../firebase";
import { createEnqueuePing, type EnqueuePing } from "../rooms/room-task-queue";
import { roomRef, type BookingDoc } from "../rooms/room-data";

export type MinuteTickDeps = {
  db: Firestore;
  now: () => number;
  enqueue: EnqueuePing;
};

/** How far back each tick looks for meetings that started or ended: one tick. */
export const TICK_MS = 60_000;

/** Enough for a busy office building; anything left over goes next minute. */
const RELEASE_BATCH = 200;

/**
 * Gives back rooms nobody checked in to: every confirmed booking whose
 * check-in deadline has passed becomes `released`. Each one is re-read in a
 * transaction, so a check-in that lands at the last second wins.
 */
export async function releaseMissedCheckIns(
  deps: Pick<MinuteTickDeps, "db" | "now">,
): Promise<number> {
  const { db } = deps;
  const now = deps.now();
  const due = await db
    .collectionGroup("bookings")
    .where("status", "==", "confirmed")
    .where("checkInDeadline", "<=", Timestamp.fromMillis(now))
    .orderBy("checkInDeadline")
    .limit(RELEASE_BATCH)
    .get();

  let released = 0;
  for (const doc of due.docs) {
    const officeId = doc.ref.path.split("/")[1] as string;
    try {
      const didRelease = await db.runTransaction(async (tx) => {
        const booking = (await tx.get(doc.ref)).data() as BookingDoc | undefined;
        const deadline = booking?.checkInDeadline?.toMillis();
        if (booking?.status !== "confirmed" || deadline === undefined || deadline > now) {
          return false;
        }
        const room = roomRef(db, officeId, booking.roomId);
        const roomExists = (await tx.get(room)).exists;
        if (roomExists) tx.update(room, { bookingSeq: FieldValue.increment(1) });
        tx.update(doc.ref, {
          status: "released",
          endedAt: Timestamp.fromMillis(now),
          updatedAt: FieldValue.serverTimestamp(),
        });
        return true;
      });
      if (didRelease) released += 1;
    } catch (error) {
      // Leave it for the next minute rather than holding up the others.
      logger.error("Couldn't release a booking", { path: doc.ref.path, error });
    }
  }
  if (released > 0) logger.info("Released rooms nobody checked in to", { released });
  return released;
}

/**
 * Pings the displays of rooms where a meeting started or ended in the last
 * tick. Nothing is written then, so nothing else would tell a display that
 * the room just became busy or free. (Releases and other changes write the
 * room, and `pingOnRoomUpdate` pings for those.)
 */
export async function pingMeetingBoundaries(deps: MinuteTickDeps): Promise<number> {
  const { db } = deps;
  const now = deps.now();
  const since = Timestamp.fromMillis(now - TICK_MS);
  const until = Timestamp.fromMillis(now);
  const snapshots = await Promise.all(
    (["start", "end"] as const).map((field) =>
      db
        .collectionGroup("bookings")
        .where("status", "==", "confirmed")
        .where(field, ">", since)
        .where(field, "<=", until)
        .get(),
    ),
  );
  const rooms = new Map<string, { officeId: string; roomId: string }>();
  for (const doc of snapshots.flatMap((snapshot) => snapshot.docs)) {
    const officeId = doc.ref.path.split("/")[1] as string;
    const { roomId } = doc.data() as BookingDoc;
    rooms.set(`${officeId}/${roomId}`, { officeId, roomId });
  }
  for (const room of rooms.values()) {
    try {
      await deps.enqueue(room, now);
    } catch (error) {
      logger.error("Couldn't queue a display ping", { ...room, error });
    }
  }
  return rooms.size;
}

let defaultEnqueue: EnqueuePing | undefined;

export async function runRoomsMinuteTick(deps?: Partial<MinuteTickDeps>): Promise<void> {
  const resolved: MinuteTickDeps = {
    db: deps?.db ?? getDb(),
    now: deps?.now ?? Date.now,
    enqueue: deps?.enqueue ?? (defaultEnqueue ??= createEnqueuePing()),
  };
  await releaseMissedCheckIns(resolved);
  await pingMeetingBoundaries(resolved);
}

export const roomsMinuteTick = onSchedule(
  {
    schedule: "every 1 minutes",
    timeZone: "UTC",
    region: "us-central1",
    // A missed minute is caught up by the next one, so don't retry.
    retryCount: 0,
  },
  () => runRoomsMinuteTick(),
);
