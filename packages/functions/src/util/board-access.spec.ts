import { describe, expect, it } from "vitest";
import type { Board } from "@blotch/model";
import { createFakeFirestore } from "../testing/fake-firestore";
import { boardRole } from "./board-access";

describe("boardRole", () => {
  const db = createFakeFirestore();
  db.seed("organizations/acme/members/teammate", { uid: "teammate", role: "member" });
  const board = (extra: Partial<Board> = {}) =>
    ({ id: "b1", ownerId: "owner", collaborators: ["collaborator"], orgId: "acme", ...extra }) as Board;
  const role = (uid: string, extra?: Partial<Board>) => boardRole(db.asFirestore(), board(extra), uid);

  it("knows the owner and the people the board is shared with", async () => {
    expect(await role("owner")).toBe("owner");
    expect(await role("collaborator")).toBe("collaborator");
    expect(await boardRole(db.asFirestore(), { id: "b1", ownerId: "owner" } as Board, "x")).toBeNull();
  });

  it("lets the rest of the organization in only once the board is open to it", async () => {
    expect(await role("teammate")).toBeNull();
    expect(await role("teammate", { visibility: "private" })).toBeNull();
    expect(await role("teammate", { visibility: "organization" })).toBe("organization");
    expect(await role("stranger", { visibility: "organization" })).toBeNull();
    expect(await role("teammate", { visibility: "organization", orgId: undefined })).toBeNull();
  });
});
