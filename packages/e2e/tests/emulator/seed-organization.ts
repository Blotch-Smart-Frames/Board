/**
 * Organizations written straight to the emulator, in the shapes the app writes them.
 */
import { randomUUID } from "node:crypto";

import { DEFAULT_ORG_COLOR, type OrgRoleId } from "@blotch/model";
import { type APIRequestContext } from "@playwright/test";

import { seedDocuments } from "./firestore";

/** An id as Firestore makes them up, 20 characters long, which the rules take for a new organization. */
export const newOrgId = (): string => randomUUID().replaceAll("-", "").slice(0, 20);

/**
 * The documents of an organization owned by `ownerId`: the organization, its owner's membership,
 * and one for everyone in `members`, with the role given.
 */
export function organizationDocuments(
  orgId: string,
  ownerId: string,
  {
    name = `E2E Org ${orgId.slice(0, 6)}`,
    color = DEFAULT_ORG_COLOR,
    members = {},
  }: {
    readonly name?: string;
    readonly color?: string;
    readonly members?: Readonly<Record<string, OrgRoleId>>;
  } = {},
): Record<string, Record<string, unknown>> {
  const now = new Date();
  const docs: Record<string, Record<string, unknown>> = {
    [`organizations/${orgId}`]: { name, color, ownerId, createdAt: now, updatedAt: now },
    [`organizations/${orgId}/members/${ownerId}`]: {
      uid: ownerId,
      role: "owner",
      addedBy: null,
      joinedAt: now,
    },
  };
  for (const [uid, role] of Object.entries(members)) {
    docs[`organizations/${orgId}/members/${uid}`] = { uid, role, addedBy: ownerId, joinedAt: now };
  }
  return docs;
}

/**
 * Writes an organization owned by `ownerId`, with everyone in `members` in it, and resolves with
 * its id.
 */
export async function seedOrganization(
  request: APIRequestContext,
  ownerId: string,
  options: Parameters<typeof organizationDocuments>[2] & { readonly orgId?: string } = {},
): Promise<string> {
  const orgId = options.orgId ?? newOrgId();
  await seedDocuments(request, organizationDocuments(orgId, ownerId, options));
  return orgId;
}

/**
 * Adds `uid` to the organization `orgId`, with the role given, as adding them from its settings
 * does. `addedBy` defaults to the owner of a test account's own organization, whose id is their UID.
 */
export async function addToOrganization(
  request: APIRequestContext,
  orgId: string,
  uid: string,
  {
    role = "member",
    addedBy = orgId,
  }: { readonly role?: OrgRoleId; readonly addedBy?: string } = {},
): Promise<void> {
  await seedDocuments(request, {
    [`organizations/${orgId}/members/${uid}`]: { uid, role, addedBy, joinedAt: new Date() },
  });
}
