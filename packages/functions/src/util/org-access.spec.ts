import { describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));

import { createFakeFirestore } from "../testing/fake-firestore";
import { orgMembersAmong, orgPermissions, permissionsIn } from "./org-access";

function seedAcme() {
  const db = createFakeFirestore();
  db.seed("organizations/acme", { name: "Acme", ownerId: "olive" });
  db.seed("organizations/acme/members/olive", { uid: "olive", role: "owner" });
  db.seed("organizations/acme/members/mo", { uid: "mo", role: "member" });
  db.seed("organizations/acme/members/bea", { uid: "bea", role: "r-bookers" });
  db.seed("organizations/acme/members/gone", { uid: "gone", role: "r-deleted" });
  db.seed("organizations/acme/members/odd", { uid: "odd" });
  db.seed("organizations/acme/roles/r-bookers", {
    name: "Bookers",
    permissions: ["rooms.book", "not.a.permission"],
  });
  return db;
}

describe("orgPermissions", () => {
  it("gives a built-in role's permissions", async () => {
    const db = seedAcme().asFirestore();

    expect(await orgPermissions(db, "acme", "olive")).toContain("offices.manage");
    expect([...(await orgPermissions(db, "acme", "mo"))!].sort()).toEqual([
      "boards.create",
      "people.addExternal",
      "rooms.book",
    ]);
  });

  it("gives a custom role's permissions, keeping only ones Board knows", async () => {
    const db = seedAcme().asFirestore();

    expect([...(await orgPermissions(db, "acme", "bea"))!]).toEqual(["rooms.book"]);
  });

  it("gives nothing for a deleted custom role, or none at all", async () => {
    const db = seedAcme().asFirestore();

    expect(await orgPermissions(db, "acme", "gone")).toEqual(new Set());
    expect(await orgPermissions(db, "acme", "odd")).toEqual(new Set());
  });

  it("is null for someone outside the organization", async () => {
    const db = seedAcme().asFirestore();

    expect(await orgPermissions(db, "acme", "stranger")).toBeNull();
    expect(await orgPermissions(db, "elsewhere", "olive")).toBeNull();
  });
});

describe("permissionsIn", () => {
  it("gives a member's permissions, and nothing to anyone outside", async () => {
    const db = seedAcme().asFirestore();

    expect([...(await permissionsIn(db, "acme", "bea"))]).toEqual(["rooms.book"]);
    expect(await permissionsIn(db, "acme", "stranger")).toEqual(new Set());
  });
});

describe("orgMembersAmong", () => {
  it("keeps the people who are in the organization", async () => {
    const db = seedAcme().asFirestore();

    expect(await orgMembersAmong(db, "acme", ["mo", "stranger", "olive"])).toEqual(
      new Set(["mo", "olive"]),
    );
    expect(await orgMembersAmong(db, "acme", [])).toEqual(new Set());
  });
});
