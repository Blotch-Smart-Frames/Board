import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request } from "firebase-functions/v2/tasks";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("firebase-functions/v2/tasks", () => ({
  onTaskDispatched: (_opts: unknown, handler: unknown) => handler,
}));
vi.mock("../firebase", () => ({ getDb: vi.fn() }));

import { getDb } from "../firebase";
import { FRAME_HOOKS } from "../rooms/frame-hooks";
import type { RoomRef } from "../rooms/room-task-queue";
import { Timestamp, createFakeFirestore } from "../testing/fake-firestore";
import { pingFrameHooks, runPingFrameHooks } from "./ping-frame-hooks";

const NOW = Date.UTC(2026, 9, 13, 9, 0);
const URL = "https://live.blotch.app/hook/frame/d1/widget/w1";
const task = { data: { officeId: "o1", roomId: "r1" } } as Request<RoomRef>;

let db: ReturnType<typeof createFakeFirestore>;

beforeEach(() => {
  db = createFakeFirestore();
  vi.mocked(getDb).mockReturnValue(db.asFirestore());
  db.seed(`${FRAME_HOOKS}/h1`, {
    officeId: "o1",
    roomId: "r1",
    url: URL,
    lastSeenAt: Timestamp.fromMillis(NOW),
    expiresAt: Timestamp.fromMillis(NOW + 60_000),
  });
});

describe("pingFrameHooks", () => {
  it("pings the room's displays", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null));
    await runPingFrameHooks(task, { db: db.asFirestore(), fetch, now: () => NOW });
    expect(fetch).toHaveBeenCalledWith(URL, expect.anything());
  });

  it("runs against the default Firestore, fetch and clock", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null));
    try {
      await (pingFrameHooks as unknown as (request: Request<RoomRef>) => Promise<void>)(task);
      expect(fetch).toHaveBeenCalledWith(URL, expect.anything());
    } finally {
      fetch.mockRestore();
      vi.useRealTimers();
    }
  });
});
