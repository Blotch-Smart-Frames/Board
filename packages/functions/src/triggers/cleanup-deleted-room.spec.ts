import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FirestoreEvent, QueryDocumentSnapshot } from "firebase-functions/v2/firestore";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("firebase-functions/v2/firestore", () => ({
  onDocumentDeleted: (_opts: unknown, handler: unknown) => handler,
}));
vi.mock("../firebase", () => ({ getDb: vi.fn() }));

import { logger } from "firebase-functions/v2";
import { getDb } from "../firebase";
import { createFakeFirestore } from "../testing/fake-firestore";
import { cleanupDeletedRoom } from "./cleanup-deleted-room";

type Event = FirestoreEvent<QueryDocumentSnapshot | undefined, { officeId: string; roomId: string }>;
const run = cleanupDeletedRoom as unknown as (event: Event) => Promise<void>;
const event = (roomId: string) => ({ params: { officeId: "o1", roomId } }) as Event;

let db: ReturnType<typeof createFakeFirestore>;

beforeEach(() => {
  db = createFakeFirestore();
  vi.mocked(getDb).mockReturnValue(db.asFirestore());
});

describe("cleanupDeletedRoom", () => {
  it("deletes only the removed room's bookings, in batches", async () => {
    for (let i = 0; i < 405; i += 1) {
      db.seed(`offices/o1/bookings/b${i}`, { roomId: "r1" });
    }
    db.seed("offices/o1/bookings/keep", { roomId: "r2" });
    db.seed("offices/o2/bookings/other-office", { roomId: "r1" });
    db.seed("roomKeys/k1", { officeId: "o1", roomId: "r1" });
    db.seed("roomKeys/k2", { officeId: "o1", roomId: "r2" });
    db.seed("roomKeys/k3", { officeId: "o2", roomId: "r1" });
    db.seed("frameHooks/h1", { officeId: "o1", roomId: "r1" });
    db.seed("frameHooks/h2", { officeId: "o1", roomId: "r2" });
    const commit = vi.spyOn(db, "commit");

    await run(event("r1"));

    expect(db.list("offices/o1/bookings")).toEqual(["offices/o1/bookings/keep"]);
    expect(db.read("offices/o2/bookings/other-office")).toBeDefined();
    expect(db.list("roomKeys")).toEqual(["roomKeys/k2", "roomKeys/k3"]);
    expect(db.list("frameHooks")).toEqual(["frameHooks/h2"]);
    expect(commit).toHaveBeenCalledTimes(4);
    expect(logger.info).toHaveBeenCalledWith("Room cleanup finished", {
      officeId: "o1",
      roomId: "r1",
      deleted: 405,
      keys: 1,
      hooks: 1,
    });
  });

  it("does nothing for a room without bookings", async () => {
    await run(event("empty"));
    expect(logger.info).toHaveBeenCalledWith("Room cleanup finished", {
      officeId: "o1",
      roomId: "empty",
      deleted: 0,
      keys: 0,
      hooks: 0,
    });
  });
});
