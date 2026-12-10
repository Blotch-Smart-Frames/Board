import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from "firebase-functions/v2";
import { Timestamp, createFakeFirestore } from "../testing/fake-firestore";
import {
  FRAME_HOOKS,
  HOOK_TTL_MS,
  MAX_HOOKS_PER_ROOM,
  deleteFrameHooks,
  hasFrameHooks,
  pingRoomHooks,
  registerFrameHook,
} from "./frame-hooks";

const NOW = Date.UTC(2026, 9, 13, 9, 0);
const room = { officeId: "o1", roomId: "r1" };
const hookUrl = (n: number) => `https://live.blotch.app/hook/frame/d${n}/widget/w${n}`;

let db: ReturnType<typeof createFakeFirestore>;
const hooks = () => db.list(FRAME_HOOKS).map((path) => db.read(path) as Record<string, unknown>);

function seedHook(id: string, fields: Record<string, unknown>) {
  db.seed(`${FRAME_HOOKS}/${id}`, {
    ...room,
    url: hookUrl(0),
    lastSeenAt: Timestamp.fromMillis(NOW),
    expiresAt: Timestamp.fromMillis(NOW + HOOK_TTL_MS),
    ...fields,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  db = createFakeFirestore();
});

describe("registerFrameHook", () => {
  it("records a display's push address for a day, and keeps it alive", async () => {
    await expect(registerFrameHook(db.asFirestore(), room, hookUrl(1), NOW)).resolves.toBe(true);
    expect(hooks()).toEqual([
      expect.objectContaining({ ...room, url: hookUrl(1) }),
    ]);
    expect((hooks()[0]!["expiresAt"] as Timestamp).toMillis()).toBe(NOW + HOOK_TTL_MS);

    await registerFrameHook(db.asFirestore(), room, hookUrl(1), NOW + 1000);
    expect(hooks()).toHaveLength(1);
    expect((hooks()[0]!["lastSeenAt"] as Timestamp).toMillis()).toBe(NOW + 1000);
  });

  it("keeps the same address for two rooms apart", async () => {
    await registerFrameHook(db.asFirestore(), room, hookUrl(1), NOW);
    await registerFrameHook(db.asFirestore(), { officeId: "o1", roomId: "r2" }, hookUrl(1), NOW);
    expect(hooks()).toHaveLength(2);
  });

  it("stops at the most displays a room can have, not counting expired ones", async () => {
    for (let i = 0; i < MAX_HOOKS_PER_ROOM; i += 1) seedHook(`live-${i}`, { url: hookUrl(i) });
    seedHook("expired", { expiresAt: Timestamp.fromMillis(NOW) });

    await expect(registerFrameHook(db.asFirestore(), room, hookUrl(99), NOW)).resolves.toBe(false);
    expect(hooks()).toHaveLength(MAX_HOOKS_PER_ROOM + 1);

    await db.doc(`${FRAME_HOOKS}/live-0`).delete();
    await expect(registerFrameHook(db.asFirestore(), room, hookUrl(99), NOW)).resolves.toBe(true);
  });

  it("counts a display whose record expired as new, so it can't take a full room past its fill", async () => {
    await registerFrameHook(db.asFirestore(), room, hookUrl(99), NOW);
    const later = NOW + HOOK_TTL_MS + 1000;
    for (let i = 0; i < MAX_HOOKS_PER_ROOM; i += 1) {
      seedHook(`live-${i}`, { url: hookUrl(i), expiresAt: Timestamp.fromMillis(later + HOOK_TTL_MS) });
    }

    await expect(registerFrameHook(db.asFirestore(), room, hookUrl(99), later)).resolves.toBe(false);
    const live = hooks().filter((hook) => (hook["expiresAt"] as Timestamp).toMillis() > later);
    expect(live).toHaveLength(MAX_HOOKS_PER_ROOM);

    await db.doc(`${FRAME_HOOKS}/live-0`).delete();
    await expect(registerFrameHook(db.asFirestore(), room, hookUrl(99), later)).resolves.toBe(true);
    expect(hooks().filter((hook) => hook["url"] === hookUrl(99))).toEqual([
      expect.objectContaining({ lastSeenAt: Timestamp.fromMillis(later) }),
    ]);
  });
});

describe("hasFrameHooks", () => {
  it("counts only live hooks for the room", async () => {
    seedHook("expired", { expiresAt: Timestamp.fromMillis(NOW) });
    seedHook("other-room", { roomId: "r2" });
    await expect(hasFrameHooks(db.asFirestore(), room, NOW)).resolves.toBe(false);

    seedHook("live", {});
    await expect(hasFrameHooks(db.asFirestore(), room, NOW)).resolves.toBe(true);
  });
});

describe("pingRoomHooks", () => {
  it("calls each live display's push address once, without following redirects", async () => {
    seedHook("a", { url: hookUrl(1) });
    seedHook("b", { url: hookUrl(2) });
    seedHook("expired", { url: hookUrl(3), expiresAt: Timestamp.fromMillis(NOW) });
    seedHook("other-room", { url: hookUrl(4), roomId: "r2" });
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));

    await expect(
      pingRoomHooks({ db: db.asFirestore(), fetch, now: () => NOW }, room),
    ).resolves.toEqual({ pinged: 2, failed: 0 });

    expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual([hookUrl(1), hookUrl(2)]);
    expect(fetch).toHaveBeenCalledWith(
      hookUrl(1),
      expect.objectContaining({ method: "GET", redirect: "manual", signal: expect.any(AbortSignal) }),
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("logs displays that didn't answer, and carries on", async () => {
    seedHook("a", { url: hookUrl(1) });
    seedHook("b", { url: hookUrl(2) });
    seedHook("c", { url: hookUrl(3) });
    const fetch = vi.fn(async (url: string) => {
      if (url === hookUrl(1)) throw new Error("timeout");
      return new Response(null, { status: url === hookUrl(2) ? 302 : 200 });
    });

    await expect(
      pingRoomHooks({ db: db.asFirestore(), fetch: fetch as typeof globalThis.fetch, now: () => NOW }, room),
    ).resolves.toEqual({ pinged: 1, failed: 2 });
    expect(logger.warn).toHaveBeenCalledWith("Some displays didn't take a ping", { ...room, failed: 2 });
  });
});

describe("deleteFrameHooks", () => {
  it("deletes a room's hooks, or a whole office's", async () => {
    seedHook("a", {});
    seedHook("b", { roomId: "r2" });
    seedHook("c", { officeId: "o2" });

    await expect(deleteFrameHooks(db.asFirestore(), room)).resolves.toBe(1);
    await expect(deleteFrameHooks(db.asFirestore(), { officeId: "o1" })).resolves.toBe(1);
    expect(db.list(FRAME_HOOKS)).toEqual([`${FRAME_HOOKS}/c`]);
  });
});
