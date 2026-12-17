import { describe, expect, it } from "vitest";
import { Timestamp, createFakeFirestore } from "../testing/fake-firestore";
import type { Board } from "@blotch/model";
import {
  ToolError,
  findMember,
  listAccessibleBoards,
  loadMembers,
  loadMyOrganizations,
  resolveList,
  resolveMembers,
  type Member,
} from "./board-data";

const ana: Member = { id: "u1", name: "Ana Smith", email: "ana@example.com", role: "owner" };

describe("listAccessibleBoards", () => {
  it("lists newest boards first, with undated boards last", async () => {
    const db = createFakeFirestore();
    db.seed("boards/legacy", { title: "Legacy", ownerId: "u1" });
    db.seed("boards/old", {
      title: "Old",
      ownerId: "u2",
      collaborators: ["u1"],
      createdAt: Timestamp.fromMillis(1_000),
    });
    db.seed("boards/new", { title: "New", ownerId: "u1", createdAt: Timestamp.fromMillis(2_000) });
    db.seed("boards/legacy-shared", { title: "Legacy shared", ownerId: "u2", collaborators: ["u1"] });
    db.seed("boards/other", { title: "Other", ownerId: "u2", createdAt: Timestamp.fromMillis(3_000) });

    const boards = await listAccessibleBoards(db.asFirestore(), "u1");

    expect(boards.slice(0, 2).map((board) => board.id)).toEqual(["new", "old"]);
    expect(boards.slice(2).map((board) => board.id).sort()).toEqual(["legacy", "legacy-shared"]);
  });

  it("adds the boards open to the user's organizations, and none from elsewhere", async () => {
    const db = createFakeFirestore();
    db.seed("organizations/acme", { name: "Acme" });
    db.seed("organizations/acme/members/u1", { uid: "u1", role: "member" });
    db.seed("organizations/other", { name: "Other" });
    db.seed("boards/open", { title: "Open", ownerId: "u2", orgId: "acme", visibility: "organization" });
    db.seed("boards/closed", { title: "Closed", ownerId: "u2", orgId: "acme", visibility: "private" });
    db.seed("boards/elsewhere", { title: "Elsewhere", ownerId: "u3", orgId: "other", visibility: "organization" });

    const boards = await listAccessibleBoards(db.asFirestore(), "u1");

    expect(boards.map((board) => board.id)).toEqual(["open"]);
  });
});

describe("loadMyOrganizations", () => {
  it("names each organization the user is in, skipping one since deleted", async () => {
    const db = createFakeFirestore();
    db.seed("organizations/acme", { name: "Acme" });
    db.seed("organizations/acme/members/u1", { uid: "u1", role: "member" });
    db.seed("organizations/nameless", {});
    db.seed("organizations/nameless/members/u1", { uid: "u1", role: "owner" });
    db.seed("organizations/gone/members/u1", { uid: "u1", role: "member" });
    db.seed("organizations/other/members/u2", { uid: "u2", role: "member" });

    expect(await loadMyOrganizations(db.asFirestore(), "u1")).toEqual(
      new Map([["acme", "Acme"], ["nameless", ""]]),
    );
    expect(await loadMyOrganizations(db.asFirestore(), "nobody")).toEqual(new Map());
  });
});

describe("loadMembers", () => {
  it("falls back to the email, then a placeholder, when a profile is incomplete", async () => {
    const db = createFakeFirestore();
    db.seed("users/u1", { email: "ana@example.com" });

    expect(await loadMembers(db.asFirestore(), { id: "b1", ownerId: "u1" } as Board)).toEqual([
      { id: "u1", name: "ana@example.com", email: "ana@example.com", role: "owner" },
    ]);
    expect(
      await loadMembers(db.asFirestore(), {
        id: "b1",
        ownerId: "u1",
        collaborators: ["u2", "u1"],
      } as Board),
    ).toEqual([
      { id: "u1", name: "ana@example.com", email: "ana@example.com", role: "owner" },
      { id: "u2", name: "Unknown user", email: "", role: "collaborator" },
    ]);
  });

  it("marks people from outside the board's organization", async () => {
    const db = createFakeFirestore();
    db.seed("organizations/acme/members/u1", { uid: "u1", role: "member" });
    db.seed("organizations/acme/members/u2", { uid: "u2", role: "member" });
    db.seed("users/u3", { displayName: "Gil Guest", email: "gil@example.com" });

    const board = { id: "b1", ownerId: "u1", collaborators: ["u3"], orgId: "acme" } as Board;
    expect(await loadMembers(db.asFirestore(), board)).toEqual([
      { id: "u1", name: "Unknown user", email: "", role: "owner" },
      { id: "u3", name: "Gil Guest", email: "gil@example.com", role: "collaborator", external: true },
    ]);
  });

  it("takes in everyone in the organization once the board is open to it", async () => {
    const db = createFakeFirestore();
    db.seed("organizations/acme/members/u1", { uid: "u1", role: "member" });
    db.seed("organizations/acme/members/u2", { uid: "u2", role: "member" });
    db.seed("users/u2", { displayName: "Mo Member", email: "mo@example.com" });

    const board = {
      id: "b1",
      ownerId: "u1",
      collaborators: ["u3"],
      orgId: "acme",
      visibility: "organization",
    } as Board;
    expect(await loadMembers(db.asFirestore(), board)).toEqual([
      { id: "u1", name: "Unknown user", email: "", role: "owner" },
      { id: "u3", name: "Unknown user", email: "", role: "collaborator", external: true },
      { id: "u2", name: "Mo Member", email: "mo@example.com", role: "organization" },
    ]);
  });
});

describe("resolveList", () => {
  it("says when a board has no lists", () => {
    expect(() => resolveList([], "To Do")).toThrow(
      new ToolError('No list matches "To Do". Lists on this board: (none).'),
    );
  });
});

describe("findMember", () => {
  it("refuses to guess between members who share a name", () => {
    const other: Member = { ...ana, id: "u2", name: "Ana Jones", email: "jones@example.com" };
    expect(() => findMember([ana, other], "ana", "u1")).toThrow(
      'More than one member matches "ana" (Ana Smith, Ana Jones); use their email instead.',
    );
    expect(() => findMember([ana, { ...other, name: "Ana Smith" }], "Ana Smith", "u1")).toThrow(
      /More than one member matches "Ana Smith"/,
    );
  });
});

describe("resolveMembers", () => {
  it("lists members without an email by name alone", () => {
    const unknown: Member = { id: "u2", name: "Unknown user", email: "", role: "collaborator" };
    expect(() => resolveMembers([ana, unknown], ["Zed"], "u1")).toThrow(
      'No member of this board matches "Zed". Members: Ana Smith <ana@example.com>, Unknown user. Only board members can be assigned: share the board with someone, from the app, to assign them.',
    );
  });
});
