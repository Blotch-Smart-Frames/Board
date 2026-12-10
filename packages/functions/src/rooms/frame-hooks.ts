import { logger } from "firebase-functions/v2";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import { hashSecret } from "../oauth/store";
import { deleteRoomScoped } from "./room-data";

/**
 * `frameHooks/{sha256(office/room|url)}`: push addresses of displays showing a
 * room, so Board can tell them to fetch again when the room changes. Displays
 * register theirs each time they fetch, and a hook expires (TTL on
 * `expiresAt`) a day after its display last did.
 */
export const FRAME_HOOKS = "frameHooks";

export type FrameHookDoc = {
  officeId: string;
  roomId: string;
  url: string;
  lastSeenAt: Timestamp;
  expiresAt: Timestamp;
};

/** A day: a display that stops fetching stops being pushed to. */
export const HOOK_TTL_MS = 24 * 60 * 60_000;
/** Plenty of displays for one room, and a bound on the calls each change makes. */
export const MAX_HOOKS_PER_ROOM = 20;
/** How long a ping waits for a display's push server. */
export const PING_TIMEOUT_MS = 5000;

type RoomRef = { officeId: string; roomId: string };

const hooksFor = (db: Firestore, { officeId, roomId }: RoomRef) =>
  db.collection(FRAME_HOOKS).where("officeId", "==", officeId).where("roomId", "==", roomId);

const live = (hook: FrameHookDoc, now: number) => hook.expiresAt.toMillis() > now;

/**
 * Records that a display at `url` shows the room, or keeps its record alive.
 * Returns false when the room already has its fill of displays.
 */
export async function registerFrameHook(
  db: Firestore,
  room: RoomRef,
  url: string,
  now: number,
): Promise<boolean> {
  const ref = db.collection(FRAME_HOOKS).doc(hashSecret(`${room.officeId}/${room.roomId}|${url}`));
  const seen = {
    lastSeenAt: Timestamp.fromMillis(now),
    expiresAt: Timestamp.fromMillis(now + HOOK_TTL_MS),
  };
  return db.runTransaction(async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists && live(existing.data() as FrameHookDoc, now)) {
      tx.update(ref, seen);
      return true;
    }
    // An expired record waiting for its TTL counts as a new display, so it
    // can't take the room past its fill.
    const others = await tx.get(hooksFor(db, room));
    const count = others.docs.filter((doc) => doc.id !== ref.id && live(doc.data() as FrameHookDoc, now)).length;
    if (count >= MAX_HOOKS_PER_ROOM) return false;
    tx.set(ref, { ...room, url, ...seen } satisfies FrameHookDoc);
    return true;
  });
}

/** Whether anything shows the room, to skip queueing pings nobody would get. */
export async function hasFrameHooks(db: Firestore, room: RoomRef, now: number): Promise<boolean> {
  const snapshot = await hooksFor(db, room).get();
  return snapshot.docs.some((doc) => live(doc.data() as FrameHookDoc, now));
}

/**
 * Tells every display showing the room to fetch again. Blotch's push server
 * answers every call the same way, so a failure here is only logged: a
 * display that's gone stops registering, and its hook expires.
 */
export async function pingRoomHooks(
  deps: { db: Firestore; fetch: typeof fetch; now: () => number },
  room: RoomRef,
): Promise<{ pinged: number; failed: number }> {
  const now = deps.now();
  const snapshot = await hooksFor(deps.db, room).get();
  const hooks = snapshot.docs
    .map((doc) => doc.data() as FrameHookDoc)
    .filter((hook) => live(hook, now));
  const results = await Promise.all(
    hooks.map(async (hook) => {
      try {
        const response = await deps.fetch(hook.url, {
          method: "GET",
          // The address was checked when it was registered; don't let a reply send Board elsewhere.
          redirect: "manual",
          signal: AbortSignal.timeout(PING_TIMEOUT_MS),
        });
        return response.ok;
      } catch {
        return false;
      }
    }),
  );
  const failed = results.filter((ok) => !ok).length;
  if (failed > 0) logger.warn("Some displays didn't take a ping", { ...room, failed });
  return { pinged: hooks.length - failed, failed };
}

/** Deletes the hooks of a whole office, or of one room in it. */
export function deleteFrameHooks(
  db: Firestore,
  scope: { officeId: string; roomId?: string },
): Promise<number> {
  return deleteRoomScoped(db, FRAME_HOOKS, scope);
}
