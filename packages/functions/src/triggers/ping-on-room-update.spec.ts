import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2/firestore", () => ({
  onDocumentUpdated: (_opts: unknown, handler: unknown) => handler,
}));
vi.mock("../firebase", () => ({ getDb: vi.fn() }));
const enqueueTask = vi.hoisted(() => vi.fn());
vi.mock("firebase-admin/functions", () => ({
  getFunctions: () => ({ taskQueue: () => ({ enqueue: enqueueTask }) }),
}));

import { getDb } from "../firebase";
import { FRAME_HOOKS } from "../rooms/frame-hooks";
import { Timestamp, createFakeFirestore } from "../testing/fake-firestore";
import { pingOnRoomUpdate, runPingOnRoomUpdate } from "./ping-on-room-update";

const NOW = Date.UTC(2026, 9, 13, 9, 0);
const params = { officeId: "o1", roomId: "r1" };

let db: ReturnType<typeof createFakeFirestore>;

function seedHook(expiresAt: number) {
  db.seed(`${FRAME_HOOKS}/h1`, {
    ...params,
    url: "https://live.blotch.app/hook/frame/d1/widget/w1",
    lastSeenAt: Timestamp.fromMillis(NOW),
    expiresAt: Timestamp.fromMillis(expiresAt),
  });
}

beforeEach(() => {
  db = createFakeFirestore();
  vi.mocked(getDb).mockReturnValue(db.asFirestore());
  enqueueTask.mockReset().mockResolvedValue(undefined);
});

describe("pingOnRoomUpdate", () => {
  it("queues a ping when something shows the room", async () => {
    seedHook(NOW + 60_000);
    const enqueue = vi.fn().mockResolvedValue(undefined);

    await runPingOnRoomUpdate(params, { db: db.asFirestore(), enqueue, now: () => NOW });

    expect(enqueue).toHaveBeenCalledWith(params, NOW);
  });

  it("queues nothing when nothing shows the room", async () => {
    seedHook(NOW);
    const enqueue = vi.fn();

    await runPingOnRoomUpdate(params, { db: db.asFirestore(), enqueue, now: () => NOW });

    expect(enqueue).not.toHaveBeenCalled();
  });

  it("uses the default Firestore, clock and task queue", async () => {
    seedHook(Date.now() + 60_000);
    const handler = pingOnRoomUpdate as unknown as (event: { params: typeof params }) => Promise<void>;

    await handler({ params });
    await handler({ params });

    expect(enqueueTask).toHaveBeenCalledTimes(2);
    expect(enqueueTask).toHaveBeenCalledWith(params, expect.anything());
  });
});
