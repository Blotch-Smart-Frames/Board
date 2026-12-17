import type { OrgPermission, OrgRoleId } from "@blotch/model";
import type { FakeFirestore } from "./fake-firestore";

/** The organization the room specs' offices belong to. */
export const ORG_ID = "acme";

/**
 * Seeds an organization with its people, each in the role given, and any
 * custom roles. The first person given owns it.
 */
export function seedOrganization(
  db: FakeFirestore,
  members: Readonly<Record<string, OrgRoleId>>,
  {
    orgId = ORG_ID,
    roles = {},
  }: {
    orgId?: string;
    roles?: Readonly<Record<string, readonly OrgPermission[]>>;
  } = {},
): void {
  const [ownerId] = Object.keys(members);
  db.seed(`organizations/${orgId}`, { name: "Acme", ownerId });
  for (const [uid, role] of Object.entries(members)) setRole(db, uid, role, orgId);
  for (const [id, permissions] of Object.entries(roles)) {
    db.seed(`organizations/${orgId}/roles/${id}`, { name: id, permissions: [...permissions] });
  }
}

/** Puts `uid` in the organization in `role`, or changes the role they hold. */
export function setRole(db: FakeFirestore, uid: string, role: OrgRoleId, orgId = ORG_ID): void {
  db.seed(`organizations/${orgId}/members/${uid}`, { uid, role });
}
