import { getFunctions, type TaskQueue } from "firebase-admin/functions";
import { createHash } from "node:crypto";

export type RoomRef = { officeId: string; roomId: string };

/** Queues a task for a room, as of `now`. */
export type EnqueueRoomTask = (room: RoomRef, now: number) => Promise<void>;
/** Queues a ping of the room's displays. */
export type EnqueuePing = EnqueueRoomTask;
/** Queues a sync of the room's Google calendar. */
export type EnqueueSync = EnqueueRoomTask;

/**
 * Requests are gathered into windows this long. The task for a window runs
 * just after it ends, so it covers every request made during it.
 */
export const ROOM_TASK_WINDOW_MS = 10_000;
const SETTLE_MS = 2_000;

export const PING_TASK_FUNCTION = "locations/us-central1/functions/pingFrameHooks";
export const SYNC_TASK_FUNCTION = "locations/us-central1/functions/syncRoomCalendar";

type Queue = Pick<TaskQueue<RoomRef>, "enqueue">;

/**
 * Enqueues a task for a room once per window: the task id names the kind of
 * task, the room and the window, and Cloud Tasks refuses a second task with
 * the same id, so a burst of requests makes one task.
 */
export function createRoomTaskQueue(prefix: string, queue: Queue): EnqueueRoomTask {
  return async (room, now) => {
    const window = Math.floor(now / ROOM_TASK_WINDOW_MS);
    const roomHash = createHash("sha256").update(`${room.officeId}/${room.roomId}`).digest("hex");
    try {
      await queue.enqueue(room, {
        id: `${prefix}-${roomHash.slice(0, 32)}-${window}`,
        scheduleTime: new Date((window + 1) * ROOM_TASK_WINDOW_MS + SETTLE_MS),
      });
    } catch (error) {
      if ((error as { code?: unknown }).code === "functions/task-already-exists") return;
      throw error;
    }
  };
}

/** Pings a room's displays through `pingFrameHooks`, once per window. */
export function createEnqueuePing(
  queue: Queue = getFunctions().taskQueue<RoomRef>(PING_TASK_FUNCTION),
): EnqueuePing {
  return createRoomTaskQueue("ping", queue);
}

/** Syncs a room's Google calendar through `syncRoomCalendar`, once per window. */
export function createEnqueueSync(
  queue: Queue = getFunctions().taskQueue<RoomRef>(SYNC_TASK_FUNCTION),
): EnqueueSync {
  return createRoomTaskQueue("sync", queue);
}
