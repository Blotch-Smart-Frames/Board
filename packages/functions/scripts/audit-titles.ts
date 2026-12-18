// Counts the tasks and lists whose titles are longer than the app, the MCP
// tools and the Firestore rules now let anyone write: 70 characters for a
// task, 30 for a list. It only reads.
//
//   npx --yes tsx@4.23.16 scripts/audit-titles.ts [--project board-by-blotch] [--list]
//
// Run from packages/functions with Application Default Credentials for an
// account that can read the project's Firestore
// (`gcloud auth application-default login`). --list prints each title found.
// It runs with tsx rather than node because it reads the limits from
// @blotch/model, whose imports Node's own TypeScript support can't follow.
import { parseArgs } from "node:util";
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { auditTitles, type OverlongTitle } from "../src/migrations/title-audit.ts";

const { values } = parseArgs({
  options: {
    project: { type: "string", default: "board-by-blotch" },
    list: { type: "boolean", default: false },
  },
});

const report = (kind: string, { scanned, overlong }: { scanned: number; overlong: OverlongTitle[] }) => {
  console.log(`${kind}: ${overlong.length} of ${scanned} too long`);
  if (!values.list) return;
  for (const { path, length, title } of overlong) console.log(`  ${path} (${length}): ${title}`);
};

async function main(): Promise<void> {
  initializeApp({ credential: applicationDefault(), projectId: values.project });
  const audit = await auditTitles(getFirestore());
  report("Tasks", audit.tasks);
  report("Lists", audit.lists);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
