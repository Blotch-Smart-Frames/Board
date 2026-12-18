import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));

import { createFakeFirestore } from "../testing/fake-firestore";
import { auditTitles } from "./title-audit";

let db: ReturnType<typeof createFakeFirestore>;

beforeEach(() => {
  db = createFakeFirestore();
});

describe("auditTitles", () => {
  it("finds the tasks and lists with titles longer than they can now have", async () => {
    db.seed("boards/roadmap/tasks/short", { title: "x".repeat(70) });
    db.seed("boards/roadmap/tasks/long", { title: "x".repeat(71) });
    // Two code units each, as the app and the rules count them.
    db.seed("boards/ideas/tasks/emoji", { title: "🚀".repeat(36) });
    db.seed("boards/ideas/tasks/untitled", { listId: "todo" });
    db.seed("boards/roadmap/lists/short", { title: "x".repeat(30) });
    db.seed("boards/roadmap/lists/long", { title: "x".repeat(31) });

    const audit = await auditTitles(db.asFirestore());

    expect(audit.tasks.scanned).toBe(4);
    expect(audit.tasks.overlong).toEqual(
      expect.arrayContaining([
        { path: "boards/roadmap/tasks/long", length: 71, title: "x".repeat(71) },
        { path: "boards/ideas/tasks/emoji", length: 72, title: "🚀".repeat(36) },
      ]),
    );
    expect(audit.tasks.overlong).toHaveLength(2);
    expect(audit.lists).toEqual({
      scanned: 2,
      overlong: [{ path: "boards/roadmap/lists/long", length: 31, title: "x".repeat(31) }],
    });
  });

  it("only looks at boards, and changes nothing", async () => {
    db.seed("users/ada/tasks/elsewhere", { title: "x".repeat(200) });
    db.seed("boards/roadmap/tasks/long", { title: "x".repeat(200) });

    const audit = await auditTitles(db.asFirestore());

    expect(audit.tasks).toEqual({
      scanned: 1,
      overlong: [{ path: "boards/roadmap/tasks/long", length: 200, title: "x".repeat(200) }],
    });
    expect(db.read("boards/roadmap/tasks/long")).toEqual({ title: "x".repeat(200) });
  });
});
