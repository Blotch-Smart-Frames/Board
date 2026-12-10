import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The Board by Blotch skill that `npx skills add Blotch-Smart-Frames/Board`
 * installs. It teaches agents to use this MCP server, so it lives beside it in
 * spirit, and its tool reference is checked against the server in
 * tools.spec.ts.
 */
const SKILL_DIR = new URL("../../../../skills/board-by-blotch/", import.meta.url);
const skill = readFileSync(new URL("SKILL.md", SKILL_DIR), "utf8");

/** The frontmatter's `name` and `description`, the two fields the skills CLI requires. */
function frontmatter(text: string): { name?: string; description?: string } {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "";
  const name = /^name: (.+)$/m.exec(block)?.[1]?.trim();
  // A folded scalar (`>-`): its indented lines, joined by spaces.
  const folded = /^description: >-\n((?: {2}.*\n?)+)/m.exec(block)?.[1];
  const description = folded
    ?.split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
  return { name, description };
}

describe("Board by Blotch skill", () => {
  it("is named after its folder, as the skills CLI requires", () => {
    expect(frontmatter(skill).name).toBe("board-by-blotch");
  });

  it("has a description within the 1,024 characters agents are shown", () => {
    const { description } = frontmatter(skill);
    expect(description?.length).toBeGreaterThan(100);
    expect(description?.length).toBeLessThanOrEqual(1024);
  });

  it("links every reference it has, and only ones that exist", () => {
    const linked = new Set([...skill.matchAll(/\]\((references\/[a-z-]+\.md)\)/g)].map((match) => match[1]));
    const files = readdirSync(new URL("references/", SKILL_DIR)).map((file) => `references/${file}`);
    expect([...linked].sort()).toEqual(files.sort());
    for (const path of linked) expect(existsSync(new URL(path as string, SKILL_DIR))).toBe(true);
  });
});
