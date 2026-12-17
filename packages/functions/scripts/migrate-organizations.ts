// Puts every board, office and person in production into one organization.
//
//   node scripts/migrate-organizations.ts --owner-email you@example.com [--name Blotch] [--dry-run] [--cleanup]
//
// Run from packages/functions with Application Default Credentials for an
// account that can write to the project's Firestore
// (`gcloud auth application-default login`). It's safe to run again: it adds
// only what's new, to the organization it made the first time.
//
// - Before deploying organizations: run it, so everyone already belongs when
//   the new app starts. Run it again after deploying, for anything made in
//   between.
// - Once offices run on organization roles (the rooms change is deployed):
//   run it with --cleanup, to take each office's own member list and roles
//   off it. Until then the app and rules still read them.
import { parseArgs } from "node:util";
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { migrateToOneOrganization } from "../src/migrations/organizations.ts";

const { values } = parseArgs({
  options: {
    project: { type: "string", default: "board-by-blotch" },
    name: { type: "string", default: "Blotch" },
    color: { type: "string", default: "#6366f1" },
    "owner-email": { type: "string" },
    "dry-run": { type: "boolean", default: false },
    cleanup: { type: "boolean", default: false },
  },
});

const ownerEmail = values["owner-email"]?.trim().toLowerCase();
if (!ownerEmail) {
  console.error("Pass --owner-email: the address the organization's owner signs in to Board with.");
  process.exit(1);
}

initializeApp({ credential: applicationDefault(), projectId: values.project });
const db = getFirestore();

const owner = await db.collection("users").where("email", "==", ownerEmail).limit(1).get();
const ownerId = owner.docs[0]?.id;
if (!ownerId) {
  console.error(`No one has signed in to Board as ${ownerEmail}.`);
  process.exit(1);
}

const report = await migrateToOneOrganization(db, {
  name: values.name,
  color: values.color,
  ownerId,
  dryRun: values["dry-run"],
  cleanup: values.cleanup,
});
console.log(values["dry-run"] ? "Dry run, nothing written:" : "Done:", report);
