import { describe, expect, it, vi, beforeEach } from "vitest";
import type {
  FirestoreEvent,
  QueryDocumentSnapshot,
} from "firebase-functions/v2/firestore";
import type { Firestore } from "firebase-admin/firestore";

vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("firebase-functions/v2/firestore", () => ({
  onDocumentDeleted: (
    _opts: unknown,
    handler: (
      event: FirestoreEvent<
        QueryDocumentSnapshot | undefined,
        { officeId: string }
      >,
    ) => Promise<void>,
  ) => handler,
}));

vi.mock("../firebase", () => ({ getDb: vi.fn() }));
const forgetGoogleConnection = vi.hoisted(() => vi.fn(async () => false));
vi.mock("../google/oauth", () => ({ forgetGoogleConnection }));
vi.mock("../google/config", () => ({ ROOMS_TOKEN_KEY: { value: () => "token-key" } }));

import { logger } from "firebase-functions/v2";
import { getDb } from "../firebase";
import {
  cleanupDeletedOffice,
  runCleanupDeletedOffice,
} from "./cleanup-deleted-office";

function makeEvent(officeId: string) {
  return { params: { officeId } } as FirestoreEvent<
    QueryDocumentSnapshot | undefined,
    { officeId: string }
  >;
}

function makeDb(keyPaths: string[] = []) {
  const doc = vi.fn((id: string) => ({ path: `offices/${id}` }));
  const keys = keyPaths.map((path) => ({ ref: { path } }));
  const query = {
    where: vi.fn(() => query),
    get: vi.fn(async () => ({ docs: keys, size: keys.length })),
  };
  const collection = vi.fn((_name: string) => ({ doc, where: query.where }));
  const recursiveDelete = vi.fn(async () => undefined);
  const batchDelete = vi.fn();
  const commit = vi.fn(async () => undefined);
  const batch = vi.fn(() => ({ delete: batchDelete, commit }));
  const db = { collection, recursiveDelete, batch } as unknown as Firestore;
  return { db, collection, doc, recursiveDelete, query, batchDelete, commit };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runCleanupDeletedOffice", () => {
  it("recursively deletes everything under the office", async () => {
    const { db, collection, doc, recursiveDelete } = makeDb();

    await runCleanupDeletedOffice(makeEvent("office-1"), { db });

    expect(collection).toHaveBeenCalledWith("offices");
    expect(doc).toHaveBeenCalledWith("office-1");
    expect(recursiveDelete).toHaveBeenCalledWith({ path: "offices/office-1" });
    expect(logger.info).toHaveBeenCalledWith("Office cleanup started", {
      officeId: "office-1",
    });
    expect(logger.info).toHaveBeenCalledWith("Office cleanup finished", {
      officeId: "office-1",
      google: false,
    });
  });

  it("revokes Board's access to the office's Google account", async () => {
    const { db } = makeDb();
    const fetch = vi.fn();
    forgetGoogleConnection.mockResolvedValueOnce(true);

    await runCleanupDeletedOffice(makeEvent("office-1"), { db, fetch, tokenKey: () => "key" });

    expect(forgetGoogleConnection).toHaveBeenCalledWith({ db, fetch, tokenKey: "key" }, "office-1");
    expect(logger.info).toHaveBeenCalledWith("Office cleanup finished", {
      officeId: "office-1",
      google: true,
    });
  });

  it("deletes the office's display keys and push addresses, which sit outside it", async () => {
    const { db, collection, query, batchDelete, commit } = makeDb([
      "roomKeys/a",
      "roomKeys/b",
    ]);

    await runCleanupDeletedOffice(makeEvent("office-1"), { db });

    expect(collection).toHaveBeenCalledWith("roomKeys");
    expect(collection).toHaveBeenCalledWith("frameHooks");
    expect(query.where).toHaveBeenCalledWith("officeId", "==", "office-1");
    expect(batchDelete).toHaveBeenCalledWith({ path: "roomKeys/a" });
    expect(batchDelete).toHaveBeenCalledWith({ path: "roomKeys/b" });
    // One batch for each collection (the stub returns the same documents for both).
    expect(commit).toHaveBeenCalledTimes(2);
  });

  it("propagates errors so the trigger retries", async () => {
    const { db, recursiveDelete } = makeDb();
    recursiveDelete.mockRejectedValueOnce(new Error("boom"));

    await expect(
      runCleanupDeletedOffice(makeEvent("office-1"), { db }),
    ).rejects.toThrow("boom");
  });

  it("falls back to the Admin Firestore when no deps are given", async () => {
    const { db, recursiveDelete } = makeDb();
    vi.mocked(getDb).mockReturnValue(db);

    await runCleanupDeletedOffice(makeEvent("office-default"));

    expect(getDb).toHaveBeenCalledTimes(1);
    expect(recursiveDelete).toHaveBeenCalledWith({
      path: "offices/office-default",
    });
    expect(forgetGoogleConnection).toHaveBeenCalledWith(
      { db, fetch: globalThis.fetch, tokenKey: "token-key" },
      "office-default",
    );
  });
});

describe("cleanupDeletedOffice", () => {
  it("is a deployable trigger handler", () => {
    expect(typeof cleanupDeletedOffice).toBe("function");
  });
});
