import { describe, expect, it, vi } from "vitest";

const taskQueue = vi.hoisted(() => vi.fn());
vi.mock("firebase-admin/functions", () => ({ getFunctions: () => ({ taskQueue }) }));

import {
  PING_TASK_FUNCTION,
  ROOM_TASK_WINDOW_MS,
  SYNC_TASK_FUNCTION,
  createEnqueuePing,
  createEnqueueSync,
} from "./room-task-queue";

const room = { officeId: "o1", roomId: "r1" };
/** 3 seconds into a window. */
const NOW = 177_000 * ROOM_TASK_WINDOW_MS + 3000;

describe("room task queues", () => {
  it("queues one ping per room and window, sent just after the window ends", async () => {
    const queue = { enqueue: vi.fn().mockResolvedValue(undefined) };
    const enqueue = createEnqueuePing(queue as never);

    await enqueue(room, NOW);
    await enqueue({ officeId: "o1", roomId: "r2" }, NOW);

    const [first, second] = queue.enqueue.mock.calls as [unknown, { id: string; scheduleTime: Date }][];
    const [data, options] = first!;
    const [, other] = second!;
    expect(data).toEqual(room);
    expect(options.id).toMatch(/^ping-[0-9a-f]{32}-177000$/);
    expect(options.scheduleTime).toEqual(new Date(177_001 * ROOM_TASK_WINDOW_MS + 2000));
    expect(other.id).not.toBe(options.id);
  });

  it("ignores a ping already queued for the window, and rethrows anything else", async () => {
    const queue = { enqueue: vi.fn() };
    const enqueue = createEnqueuePing(queue as never);

    queue.enqueue.mockRejectedValueOnce(Object.assign(new Error("exists"), { code: "functions/task-already-exists" }));
    await expect(enqueue(room, NOW)).resolves.toBeUndefined();

    const failure = Object.assign(new Error("denied"), { code: "functions/permission-denied" });
    queue.enqueue.mockRejectedValueOnce(failure);
    await expect(enqueue(room, NOW)).rejects.toBe(failure);
  });

  it("uses the pingFrameHooks task queue by default", async () => {
    const queue = { enqueue: vi.fn().mockResolvedValue(undefined) };
    taskQueue.mockReturnValue(queue);

    await createEnqueuePing()(room, NOW);

    expect(taskQueue).toHaveBeenCalledWith(PING_TASK_FUNCTION);
    expect(queue.enqueue).toHaveBeenCalled();
  });

  it("queues calendar syncs on their own queue, apart from pings", async () => {
    const queue = { enqueue: vi.fn().mockResolvedValue(undefined) };
    taskQueue.mockReturnValue(queue);

    await createEnqueueSync()(room, NOW);
    await createEnqueuePing(queue as never)(room, NOW);

    expect(taskQueue).toHaveBeenCalledWith(SYNC_TASK_FUNCTION);
    const [sync, ping] = (queue.enqueue.mock.calls as [unknown, { id: string }][]).map(([, options]) => options);
    expect(sync!.id).toMatch(/^sync-[0-9a-f]{32}-177000$/);
    expect(ping!.id).toBe(sync!.id.replace("sync-", "ping-"));
  });
});
