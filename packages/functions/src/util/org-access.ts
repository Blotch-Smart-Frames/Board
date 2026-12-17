import type { Firestore } from "firebase-admin/firestore";
import { isBuiltInRole, rolePermissions, type OrgPermission } from "@blotch/model";

const organizationRef = (db: Firestore, orgId: string) =>
  db.collection("organizations").doc(orgId);

/**
 * What `uid` may do in the organization `orgId`, by their role: a built-in
 * role's permissions, or a custom role's, as the Firestore rules read them.
 * Null when they aren't in it.
 */
export async function orgPermissions(
  db: Firestore,
  orgId: string,
  uid: string,
): Promise<ReadonlySet<OrgPermission> | null> {
  const org = organizationRef(db, orgId);
  const member = await org.collection("members").doc(uid).get();
  if (!member.exists) return null;
  const role = member.get("role") as string | undefined;
  if (!role || isBuiltInRole(role)) return rolePermissions(role);
  // A deleted role has no document, so lets them do nothing.
  const custom = await org.collection("roles").doc(role).get();
  const permissions = (custom.get("permissions") as OrgPermission[] | undefined) ?? [];
  return rolePermissions(role, [{ id: role, permissions }]);
}

/** What `uid` may do in the organization `orgId`: nothing when they aren't in it. */
export async function permissionsIn(
  db: Firestore,
  orgId: string,
  uid: string,
): Promise<ReadonlySet<OrgPermission>> {
  return (await orgPermissions(db, orgId, uid)) ?? new Set();
}

/** Which of `userIds` are in the organization `orgId`. */
export async function orgMembersAmong(
  db: Firestore,
  orgId: string,
  userIds: readonly string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const members = organizationRef(db, orgId).collection("members");
  const snapshots = await db.getAll(...userIds.map((uid) => members.doc(uid)));
  return new Set(snapshots.filter((snapshot) => snapshot.exists).map((snapshot) => snapshot.id));
}
