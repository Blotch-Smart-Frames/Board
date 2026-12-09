import { getFunctions, type TaskQueue } from "firebase-admin/functions";
import { createHash } from "node:crypto";

export type RoomRef = { officeId: string; roomId: string };

/** Queues a ping of the room's displays. */
export type EnqueuePing = (room: RoomRef, now: number) => Promise<void>;

/**
 * Changes are gathered into windows this long. The ping for a window goes
 * out just after it ends, so it carries every change made during it.
 */
export const PING_WINDOW_MS = 10_000;
const PING_SETTLE_MS = 2_000;

export const PING_TASK_FUNCTION = "locations/us-central1/functions/pingFrameHooks";

/**
 * Enqueues `pingFrameHooks` for a room once per window: the task id names the
 * room and window, and Cloud Tasks refuses a second task with the same id, so
 * a burst of changes makes one ping.
 */
export function createEnqueuePing(
  queue: Pick<TaskQueue<RoomRef>, "enqueue"> = getFunctions().taskQueue<RoomRef>(PING_TASK_FUNCTION),
): EnqueuePing {
  return async (room, now) => {
    const window = Math.floor(now / PING_WINDOW_MS);
    const roomHash = createHash("sha256").update(`${room.officeId}/${room.roomId}`).digest("hex");
    try {
      await queue.enqueue(room, {
        id: `ping-${roomHash.slice(0, 32)}-${window}`,
        scheduleTime: new Date((window + 1) * PING_WINDOW_MS + PING_SETTLE_MS),
      });
    } catch (error) {
      if ((error as { code?: unknown }).code === "functions/task-already-exists") return;
      throw error;
    }
  };
}
