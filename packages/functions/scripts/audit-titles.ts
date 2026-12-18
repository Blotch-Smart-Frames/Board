// Counts the tasks and lists whose titles are longer than the app and the MCP
// tools let anyone write: 70 characters for a task, which the Firestore rules
// hold to as well, and 30 for a list, which they don't. It only reads.
//
//   npx --yes tsx@4.23.16 scripts/audit-titles.ts [--project board-by-blotch] [--list]
//
// Run from packages/functions with Application Default Credentials for an
// account that can read the project's Firestore
// (`gcloud auth application-default login`). --list prints each title found,
// escaped and in quotes.
// It runs with tsx rather than node because it reads the limits from
// @blotch/model, whose imports Node's own TypeScript support can't follow.
import { parseArgs } from "node:util";
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { auditReport, auditTitles } from "../src/migrations/title-audit.ts";

const { values } = parseArgs({
  options: {
    project: { type: "string", default: "board-by-blotch" },
    list: { type: "boolean", default: false },
  },
});

async function main(): Promise<void> {
  initializeApp({ credential: applicationDefault(), projectId: values.project });
  const audit = await auditTitles(getFirestore());
  for (const line of auditReport(audit, values.list)) console.log(line);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
