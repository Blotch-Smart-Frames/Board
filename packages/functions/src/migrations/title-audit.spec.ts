import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));

import { createFakeFirestore } from "../testing/fake-firestore";
import { auditReport, auditTitles, type TitleAudit } from "./title-audit";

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

describe("auditReport", () => {
  // A title written straight through the Firestore SDK can hold anything,
  // such as a line break followed by what looks like another entry, a
  // terminal escape that clears the screen, a line separator that some
  // viewers break the line at, or a right-to-left override.
  const forged = `Plan\n  "boards/other/tasks/t" (1): "x"\u001b[2J\u009b\u2028\u202e`;
  const audit: TitleAudit = {
    tasks: { scanned: 3, overlong: [{ path: "boards/b/tasks/t", length: 71, title: forged }] },
    lists: { scanned: 2, overlong: [] },
  };

  it("lists each title as escaped text, on the line of its own entry", () => {
    const lines = auditReport(audit, true);

    expect(lines).toEqual([
      "Tasks: 1 of 3 too long",
      '  "boards/b/tasks/t" (71): "Plan\\n  \\"boards/other/tasks/t\\" (1): \\"x\\"\\u001b[2J\\u009b\\u2028\\u202e"',
      "Lists: 0 of 2 too long",
    ]);
    expect(lines.join("\n")).not.toMatch(
      /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/,
    );
  });

  it("gives only the counts unless asked for the titles", () => {
    expect(auditReport(audit, false)).toEqual(["Tasks: 1 of 3 too long", "Lists: 0 of 2 too long"]);
  });
});
