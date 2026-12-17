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
  offboardOrganizationMember,
  runOffboardOrganizationMember,
} from "./offboard-organization-member";

type Event = FirestoreEvent<QueryDocumentSnapshot | undefined, { orgId: string; uid: string }>;
/** The removal, made now: after everything a test seeds before it. */
const event = (orgId: string, uid: string, time = new Date()) =>
  ({ params: { orgId, uid }, time: time.toISOString() }) as Event;

beforeEach(() => {
  vi.clearAllMocks();
});

function seedAcme() {
  const db = createFakeFirestore();
  db.seed("organizations/acme", { name: "Acme", ownerId: "olive" });
  db.seed("organizations/acme/members/olive", { uid: "olive", role: "owner" });
  // Someone who has just left Acme: their member document is gone.
  db.seed("boards/shared", { orgId: "acme", ownerId: "olive", collaborators: ["leaver", "mo"] });
  db.seed("boards/theirs", { orgId: "acme", ownerId: "leaver", collaborators: ["olive", "mo"] });
  db.seed("boards/open", { orgId: "acme", ownerId: "mo", collaborators: [], visibility: "organization" });
  db.seed("boards/elsewhere", { orgId: "other", ownerId: "leaver", collaborators: ["x"] });
  db.seed("boards/shared-elsewhere", { orgId: "other", ownerId: "x", collaborators: ["leaver"] });
  return db;
}

describe("runOffboardOrganizationMember", () => {
  it("takes them off the organization's boards, and hands the owner the ones they owned", async () => {
    const db = seedAcme();

    await runOffboardOrganizationMember(event("acme", "leaver"), { db: db.asFirestore() });

    expect(db.read("boards/shared")).toMatchObject({ ownerId: "olive", collaborators: ["mo"] });
    expect(db.read("boards/theirs")).toMatchObject({ ownerId: "olive", collaborators: ["mo"] });
    expect(db.read("boards/theirs")?.updatedAt).toBeDefined();
    expect(db.read("boards/open")).toEqual({
      orgId: "acme",
      ownerId: "mo",
      collaborators: [],
      visibility: "organization",
    });
    expect(db.read("boards/elsewhere")).toMatchObject({ ownerId: "leaver", collaborators: ["x"] });
    expect(db.read("boards/shared-elsewhere")).toMatchObject({ collaborators: ["leaver"] });
    expect(logger.info).toHaveBeenCalledWith("Organization member offboarded", {
      orgId: "acme",
      uid: "leaver",
      boardsLeft: 1,
      boardsHandedOver: 1,
    });
  });

  it("leaves boards made since they left, which can only have them on from outside", async () => {
    const db = seedAcme();
    const leftAt = new Date();
    const later = new Date(leftAt.getTime() + 1);
    db.seed(
      "boards/shared-since",
      { orgId: "acme", ownerId: "olive", collaborators: ["leaver"] },
      { createTime: later },
    );
    db.seed(
      "boards/made-since",
      { orgId: "acme", ownerId: "leaver", collaborators: [] },
      { createTime: later },
    );

    await runOffboardOrganizationMember(event("acme", "leaver", leftAt), { db: db.asFirestore() });

    expect(db.read("boards/shared-since")).toMatchObject({ collaborators: ["leaver"] });
    expect(db.read("boards/made-since")).toMatchObject({ ownerId: "leaver" });
    // The ones from before still go.
    expect(db.read("boards/shared")).toMatchObject({ collaborators: ["mo"] });
  });

  it("works through more boards than fit in one batch", async () => {
    const db = createFakeFirestore();
    db.seed("organizations/acme", { name: "Acme", ownerId: "olive" });
    for (let i = 0; i < 450; i++) db.seed(`boards/b${i}`, { orgId: "acme", ownerId: "o", collaborators: ["leaver"] });

    await runOffboardOrganizationMember(event("acme", "leaver"), { db: db.asFirestore() });

    expect(db.read("boards/b0")?.collaborators).toEqual([]);
    expect(db.read("boards/b449")?.collaborators).toEqual([]);
  });

  it("keeps their boards when the organization has no owner to hand them to", async () => {
    const db = createFakeFirestore();
    db.seed("organizations/acme", { name: "Acme" });
    db.seed("boards/theirs", { orgId: "acme", ownerId: "leaver", collaborators: [] });

    await runOffboardOrganizationMember(event("acme", "leaver"), { db: db.asFirestore() });

    expect(db.read("boards/theirs")).toEqual({ orgId: "acme", ownerId: "leaver", collaborators: [] });
  });

  it("leaves everything when the organization is being deleted, or they're back in it", async () => {
    const gone = createFakeFirestore();
    gone.seed("boards/shared", { orgId: "acme", ownerId: "olive", collaborators: ["leaver"] });
    await runOffboardOrganizationMember(event("acme", "leaver"), { db: gone.asFirestore() });
    expect(gone.read("boards/shared")?.collaborators).toEqual(["leaver"]);

    const back = seedAcme();
    back.seed("organizations/acme/members/leaver", { uid: "leaver", role: "member" });
    await runOffboardOrganizationMember(event("acme", "leaver"), { db: back.asFirestore() });
    expect(back.read("boards/shared")?.collaborators).toEqual(["leaver", "mo"]);
    expect(back.read("boards/theirs")?.ownerId).toBe("leaver");
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("uses the app's database by default, and is wired as a trigger", async () => {
    const db = createFakeFirestore();
    vi.mocked(getDb).mockReturnValue(db.asFirestore());

    await (offboardOrganizationMember as unknown as (e: Event) => Promise<void>)(event("acme", "x"));

    expect(getDb).toHaveBeenCalled();
  });
});
