// Moves everything made before organizations into one. Run by
// scripts/migrate-organizations.ts, straight from Node, so it imports nothing
// at run time but the Admin SDK: no relative modules, and types only from the
// model.
import { FieldValue, type Firestore, type WriteBatch } from "firebase-admin/firestore";
import type { BuiltInRoleId } from "@blotch/model";

/** Where the migration notes which organization it made, so running it again adds to that one. */
export const MIGRATION_MARKER = "migrations/organizations";

/** Well under Firestore's 500 writes in one batch. */
const BATCH_SIZE = 400;

/** The fields an office kept its own people in, before its organization did. */
const LEGACY_OFFICE_FIELDS = ["ownerId", "memberIds", "adminIds", "roomManagerIds"] as const;

export type MigrationOptions = {
  /** The organization's name, when the migration makes it. */
  name: string;
  /** Its color, a six-digit hex color. */
  color: string;
  /** Who owns it. */
  ownerId: string;
  /** Report what would change, and change nothing. */
  dryRun?: boolean;
  /**
   * Also take each office's own owner, member list and roles off it. Only once
   * the rules and the app that read the organization's members instead are
   * live: until then, the offices still need them.
   */
  cleanup?: boolean;
};

export type MigrationReport = {
  /** The organization everything is in, or null in a dry run that would make it. */
  orgId: string | null;
  createdOrganization: boolean;
  /** People added, and people who were already members. */
  members: { added: number; already: number };
  /** Boards and offices moved into the organization. */
  boards: number;
  offices: number;
  /** Offices whose own member lists and roles were taken off. */
  officesCleaned: number;
};

type Data = Record<string, unknown>;

const RANK: Record<BuiltInRoleId, number> = { owner: 0, admin: 1, roomManager: 2, member: 3 };

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** Keeps the stronger of two built-in roles. */
function stronger(a: BuiltInRoleId | undefined, b: BuiltInRoleId): BuiltInRoleId {
  return a !== undefined && RANK[a] <= RANK[b] ? a : b;
}

/** Writes in batches no bigger than Firestore takes, unless it's a dry run. */
class Writer {
  private batch: WriteBatch | null = null;
  private pending = 0;
  // Plain fields, not parameter properties, which Node can't run as TypeScript.
  private readonly db: Firestore;
  private readonly dryRun: boolean;

  constructor(db: Firestore, dryRun: boolean) {
    this.db = db;
    this.dryRun = dryRun;
  }

  add(write: (batch: WriteBatch) => void): void {
    if (this.dryRun) return;
    this.batch ??= this.db.batch();
    write(this.batch);
    this.pending += 1;
  }

  async flushIfFull(): Promise<void> {
    if (this.pending >= BATCH_SIZE) await this.flush();
  }

  async flush(): Promise<void> {
    if (!this.batch) return;
    await this.batch.commit();
    this.batch = null;
    this.pending = 0;
  }
}

/**
 * Puts every board and office into one organization, and everyone who uses
 * Board into it as a member. Run it again and it adds only what's new, to
 * the same organization.
 *
 * Roles carry over from the offices: an office's owner or admin becomes an
 * admin, its room managers room managers, everyone else a member, and the
 * owner given owns the organization. Boards stay shared with exactly whom
 * they were, and open to no one else.
 */
export async function migrateToOneOrganization(
  db: Firestore,
  options: MigrationOptions,
): Promise<MigrationReport> {
  const writer = new Writer(db, options.dryRun ?? false);
  const marker = await db.doc(MIGRATION_MARKER).get();
  const markedOrgId = (marker.data() as Data | undefined)?.orgId;
  const existingOrgId = typeof markedOrgId === "string" ? markedOrgId : null;
  const orgId = existingOrgId ?? (options.dryRun ? null : db.collection("organizations").doc().id);
  const orgRef = orgId === null ? null : db.collection("organizations").doc(orgId);

  if (existingOrgId === null && orgRef !== null) {
    writer.add((batch) => {
      batch.set(orgRef, {
        name: options.name,
        color: options.color,
        ownerId: options.ownerId,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      batch.set(db.doc(MIGRATION_MARKER), {
        orgId: orgRef.id,
        migratedAt: FieldValue.serverTimestamp(),
      });
    });
  }

  const [users, boards, offices] = await Promise.all([
    db.collection("users").get(),
    db.collection("boards").get(),
    db.collection("offices").get(),
  ]);

  // Everyone, with the strongest role any office gave them.
  const roles = new Map<string, BuiltInRoleId>();
  const give = (uid: unknown, role: BuiltInRoleId) => {
    if (typeof uid === "string" && uid !== "") roles.set(uid, stronger(roles.get(uid), role));
  };
  for (const user of users.docs) give(user.id, "member");
  for (const board of boards.docs) {
    const data = board.data() as Data;
    give(data.ownerId, "member");
    for (const uid of strings(data.collaborators)) give(uid, "member");
  }
  for (const office of offices.docs) {
    const data = office.data() as Data;
    give(data.ownerId, "admin");
    for (const uid of strings(data.adminIds)) give(uid, "admin");
    for (const uid of strings(data.roomManagerIds)) give(uid, "roomManager");
    for (const uid of strings(data.memberIds)) give(uid, "member");
  }
  roles.set(options.ownerId, "owner");

  const already = new Set(
    orgRef === null ? [] : (await orgRef.collection("members").get()).docs.map((doc) => doc.id),
  );
  let added = 0;
  for (const [uid, role] of [...roles].sort(([a], [b]) => a.localeCompare(b))) {
    if (already.has(uid)) continue;
    added += 1;
    writer.add((batch) =>
      batch.set(orgRef!.collection("members").doc(uid), {
        uid,
        role,
        addedBy: uid === options.ownerId ? null : options.ownerId,
        joinedAt: FieldValue.serverTimestamp(),
      }),
    );
    await writer.flushIfFull();
  }

  let movedBoards = 0;
  for (const board of boards.docs) {
    if ((board.data() as Data).orgId !== undefined) continue;
    movedBoards += 1;
    writer.add((batch) => batch.update(board.ref, { orgId, visibility: "private" }));
    await writer.flushIfFull();
  }

  let movedOffices = 0;
  let cleanedOffices = 0;
  for (const office of offices.docs) {
    const data = office.data() as Data;
    const moving = data.orgId === undefined;
    const cleaning =
      options.cleanup === true &&
      (moving || data.orgId === orgId) &&
      LEGACY_OFFICE_FIELDS.some((field) => data[field] !== undefined);
    if (!moving && !cleaning) continue;
    if (moving) movedOffices += 1;
    if (cleaning) cleanedOffices += 1;
    const update: Data = moving ? { orgId } : {};
    if (cleaning) for (const field of LEGACY_OFFICE_FIELDS) update[field] = FieldValue.delete();
    writer.add((batch) => batch.update(office.ref, update));
    await writer.flushIfFull();
  }

  await writer.flush();
  return {
    orgId,
    createdOrganization: existingOrgId === null,
    members: { added, already: already.size },
    boards: movedBoards,
    offices: movedOffices,
    officesCleaned: cleanedOffices,
  };
}
