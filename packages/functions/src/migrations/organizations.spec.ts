import { beforeEach, describe, expect, it } from "vitest";
import { vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));

import { createFakeFirestore } from "../testing/fake-firestore";
import { MIGRATION_MARKER, migrateToOneOrganization } from "./organizations";

const options = { name: "Blotch", color: "#6366f1", ownerId: "grace" };

let db: ReturnType<typeof createFakeFirestore>;

beforeEach(() => {
  db = createFakeFirestore();
  db.seed("users/grace", { email: "grace@example.com" });
  db.seed("users/ada", { email: "ada@example.com" });
  db.seed("users/bob", { email: "bob@example.com" });
  db.seed("users/cy", { email: "cy@example.com" });
  db.seed("boards/roadmap", { title: "Roadmap", ownerId: "ada", collaborators: ["bob", "nameless", 7] });
  db.seed("boards/ideas", { title: "Ideas", ownerId: "grace", collaborators: [] });
  db.seed("offices/hq", {
    name: "HQ",
    ownerId: "bob",
    memberIds: ["bob", "ada", "cy", "grace"],
    adminIds: ["ada"],
    roomManagerIds: ["cy"],
  });
  db.seed("offices/studio", { name: "Studio", ownerId: "", memberIds: "not a list" });
});

const member = (uid: string) => db.read(`${orgPath()}/members/${uid}`);
const orgPath = () => `organizations/${db.read(MIGRATION_MARKER)!.orgId as string}`;

describe("migrateToOneOrganization", () => {
  it("makes one organization and puts every person, board and office in it", async () => {
    const report = await migrateToOneOrganization(db.asFirestore(), options);

    expect(report).toEqual({
      orgId: expect.any(String),
      createdOrganization: true,
      members: { added: 5, already: 0 },
      boards: 2,
      offices: 2,
      officesCleaned: 0,
    });
    expect(db.read(MIGRATION_MARKER)).toMatchObject({ orgId: report.orgId });
    expect(db.read(orgPath())).toMatchObject({
      name: "Blotch",
      color: "#6366f1",
      ownerId: "grace",
    });
    expect(member("grace")).toMatchObject({ uid: "grace", role: "owner", addedBy: null });
    // An office's owner or admin runs the organization; its room managers keep their role.
    expect(member("bob")).toMatchObject({ role: "admin", addedBy: "grace" });
    expect(member("ada")).toMatchObject({ role: "admin" });
    expect(member("cy")).toMatchObject({ role: "roomManager" });
    // Someone on a board without a profile still joins.
    expect(member("nameless")).toMatchObject({ role: "member" });
    expect(db.read("boards/roadmap")).toMatchObject({ orgId: report.orgId, visibility: "private" });
    expect(db.read("offices/hq")).toMatchObject({ orgId: report.orgId, memberIds: expect.any(Array) });
  });

  it("adds only what's new when run again, to the same organization", async () => {
    const first = await migrateToOneOrganization(db.asFirestore(), options);
    db.seed("users/di", { email: "di@example.com" });
    db.seed("boards/later", { title: "Later", ownerId: "di", collaborators: [] });

    const second = await migrateToOneOrganization(db.asFirestore(), { ...options, name: "Ignored" });

    expect(second).toEqual({
      orgId: first.orgId,
      createdOrganization: false,
      members: { added: 1, already: 5 },
      boards: 1,
      offices: 0,
      officesCleaned: 0,
    });
    expect(db.read(orgPath())).toMatchObject({ name: "Blotch" });
    expect(db.list(`${orgPath()}/members`)).toHaveLength(6);
  });

  it("takes offices' own member lists and roles off them when asked", async () => {
    // Moved into the organization first, and only later cleaned, once the new app is live.
    db.seed("offices/early", { name: "Early", ownerId: "ada", memberIds: ["ada"], adminIds: [] });
    await migrateToOneOrganization(db.asFirestore(), options);
    db.seed("offices/late", { name: "Late", ownerId: "ada", memberIds: ["ada"], adminIds: [] });

    const report = await migrateToOneOrganization(db.asFirestore(), { ...options, cleanup: true });
    db.seed("offices/elsewhere", { orgId: "another-org", memberIds: ["x"] });

    expect(report.offices).toBe(1);
    expect(report.officesCleaned).toBe(4);
    expect(db.read("offices/early")).toEqual({ name: "Early", orgId: report.orgId });
    expect(db.read("offices/late")).toEqual({ name: "Late", orgId: report.orgId });
    const hq = db.read("offices/hq")!;
    expect(hq.orgId).toBe(report.orgId);
    for (const field of ["ownerId", "memberIds", "adminIds", "roomManagerIds"]) {
      expect(hq[field]).toBeUndefined();
    }

    const again = await migrateToOneOrganization(db.asFirestore(), { ...options, cleanup: true });
    expect(again.officesCleaned).toBe(0);
    expect(db.read("offices/elsewhere")!.memberIds).toEqual(["x"]);
  });

  it("changes nothing in a dry run", async () => {
    for (let i = 0; i < 450; i++) db.seed(`users/u${i}`, {});

    const report = await migrateToOneOrganization(db.asFirestore(), { ...options, dryRun: true });

    expect(report).toEqual({
      orgId: null,
      createdOrganization: true,
      members: { added: 455, already: 0 },
      boards: 2,
      offices: 2,
      officesCleaned: 0,
    });
    expect(db.read(MIGRATION_MARKER)).toBeUndefined();
    expect(db.read("boards/roadmap")!.orgId).toBeUndefined();
  });

  it("writes in batches Firestore takes", async () => {
    for (let i = 0; i < 450; i++) db.seed(`users/u${i}`, {});

    const report = await migrateToOneOrganization(db.asFirestore(), options);

    expect(report.members.added).toBe(455);
    expect(db.list(`${orgPath()}/members`)).toHaveLength(455);
  });
});
