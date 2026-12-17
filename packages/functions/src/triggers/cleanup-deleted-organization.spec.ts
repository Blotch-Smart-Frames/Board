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
import {
  cleanupDeletedOrganization,
  runCleanupDeletedOrganization,
} from "./cleanup-deleted-organization";

type Event = FirestoreEvent<QueryDocumentSnapshot | undefined, { orgId: string }>;
const event = (orgId: string) => ({ params: { orgId } }) as Event;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runCleanupDeletedOrganization", () => {
  it("deletes the organization's boards, offices, members, roles and invitations", async () => {
    const db = createFakeFirestore();
    for (let i = 0; i < 450; i++) db.seed(`boards/b${i}`, { orgId: "acme" });
    db.seed("boards/other", { orgId: "elsewhere-org" });
    db.seed("offices/hq", { orgId: "acme" });
    db.seed("offices/elsewhere", { orgId: "elsewhere-org" });
    db.seed("organizations/acme/members/ada", { uid: "ada", role: "owner" });
    db.seed("organizations/acme/roles/r-guests", { name: "Guests", permissions: [] });
    db.seed("organizations/acme/invites/bob@example.com", { email: "bob@example.com" });

    await runCleanupDeletedOrganization(event("acme"), { db: db.asFirestore() });

    expect(db.list("boards")).toEqual(["boards/other"]);
    expect(db.list("offices")).toEqual(["offices/elsewhere"]);
    expect(db.list("organizations/acme/members")).toEqual([]);
    expect(db.list("organizations/acme/roles")).toEqual([]);
    expect(db.list("organizations/acme/invites")).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith("Organization cleanup finished", {
      orgId: "acme",
      boards: 450,
      offices: 1,
    });
  });

  it("uses the app's database by default, and is wired as a trigger", async () => {
    const db = createFakeFirestore();
    vi.mocked(getDb).mockReturnValue(db.asFirestore());

    await (cleanupDeletedOrganization as unknown as (e: Event) => Promise<void>)(event("acme"));

    expect(getDb).toHaveBeenCalled();
  });
});
