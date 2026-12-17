import type { FirestoreTimestamp } from './index';

/**
 * Organizations. Everything in Board belongs to one: its boards, and its
 * offices with their rooms. People belong to as many as they're added to,
 * and work in one at a time.
 *
 * Firestore layout:
 * - `organizations/{orgId}`: {@link Organization}
 * - `organizations/{orgId}/members/{uid}`: {@link OrganizationMember}
 * - `organizations/{orgId}/roles/{roleId}`: {@link OrganizationRole}, the org's custom roles
 * - `organizations/{orgId}/invites/{email}`: {@link OrganizationInvite}, for people who
 *   haven't signed in to Board yet
 */

/**
 * What a role lets its holders do. Firestore rules (`allPermissions`) and the
 * functions check these, so keep the rules' list in step.
 */
export const ORG_PERMISSIONS = [
  'organization.edit',
  'members.add',
  'members.remove',
  'roles.assign',
  'roles.manage',
  'boards.create',
  'people.addExternal',
  'offices.manage',
  'rooms.manage',
  'rooms.book',
  'bookings.manage',
] as const;

export type OrgPermission = (typeof ORG_PERMISSIONS)[number];

export type OrgPermissionInfo = { label: string; description: string };

export const ORG_PERMISSION_INFO: Record<OrgPermission, OrgPermissionInfo> = {
  'organization.edit': {
    label: 'Edit the organization',
    description: 'Change its name and color.',
  },
  'members.add': {
    label: 'Add members',
    description: 'Add people to the organization, or invite them by email.',
  },
  'members.remove': {
    label: 'Remove members',
    description: 'Take people out of the organization.',
  },
  'roles.assign': {
    label: 'Change roles',
    description: "Change a member's role.",
  },
  'roles.manage': {
    label: 'Manage custom roles',
    description: 'Create, edit and delete custom roles.',
  },
  'boards.create': {
    label: 'Create boards',
    description: 'Start new boards in the organization.',
  },
  'people.addExternal': {
    label: 'Add people from outside',
    description: 'Share boards with, and ask to meetings, people outside the organization.',
  },
  'offices.manage': {
    label: 'Manage offices',
    description: 'Create, set up and delete offices, and connect their Google account.',
  },
  'rooms.manage': {
    label: 'Manage rooms',
    description: "Set up rooms, their door displays and calendars, and offices' facilities.",
  },
  'rooms.book': {
    label: 'Book rooms',
    description: 'Book meeting rooms in any of the offices.',
  },
  'bookings.manage': {
    label: "Manage everyone's bookings",
    description: 'Move, change and cancel bookings other people made.',
  },
};

/** Groups for laying out the permissions, in order. */
export const ORG_PERMISSION_GROUPS: readonly {
  label: string;
  permissions: readonly OrgPermission[];
}[] = [
  {
    label: 'Organization',
    permissions: [
      'organization.edit',
      'members.add',
      'members.remove',
      'roles.assign',
      'roles.manage',
    ],
  },
  { label: 'Boards', permissions: ['boards.create', 'people.addExternal'] },
  {
    label: 'Meeting rooms',
    permissions: ['offices.manage', 'rooms.manage', 'rooms.book', 'bookings.manage'],
  },
];

/** The roles every organization has. Their permissions are fixed. */
export const BUILT_IN_ROLES = ['owner', 'admin', 'roomManager', 'member'] as const;

export type BuiltInRoleId = (typeof BUILT_IN_ROLES)[number];

/** A built-in role, or the id of one of the organization's custom roles. */
export type OrgRoleId = BuiltInRoleId | (string & {});

/** Custom role ids start with this, so they never clash with a built-in one. */
export const CUSTOM_ROLE_PREFIX = 'r-';

export type BuiltInRole = {
  name: string;
  description: string;
  permissions: readonly OrgPermission[];
};

/**
 * Firestore rules (`rolePermissions`) hold the built-in roles to these
 * permissions, so keep the two in step.
 */
export const BUILT_IN_ROLE_INFO: Record<BuiltInRoleId, BuiltInRole> = {
  owner: {
    name: 'Owner',
    description: 'Everything an admin can do, plus handing the organization on and deleting it.',
    permissions: ORG_PERMISSIONS,
  },
  admin: {
    name: 'Admin',
    description: 'Runs the organization: its members, roles, boards and meeting rooms.',
    permissions: ORG_PERMISSIONS,
  },
  roomManager: {
    name: 'Room manager',
    description: 'Sets up rooms and their door displays, and works on boards like a member.',
    permissions: ['boards.create', 'people.addExternal', 'rooms.manage', 'rooms.book'],
  },
  member: {
    name: 'Member',
    description: 'Works on boards and books meeting rooms.',
    permissions: ['boards.create', 'people.addExternal', 'rooms.book'],
  },
};

/**
 * The most custom roles an organization makes. The settings page offers no
 * more; Firestore rules can't count them, so they don't hold anyone to it.
 */
export const MAX_CUSTOM_ROLES = 20;
export const MAX_ROLE_NAME_LENGTH = 40;
export const MAX_ORG_NAME_LENGTH = 80;

/**
 * Colors an organization can take, for its mark in the switcher and its
 * transition. Firestore rules take any six-digit hex color.
 */
export const ORG_COLORS = [
  '#6366f1',
  '#0ea5e9',
  '#14b8a6',
  '#22c55e',
  '#eab308',
  '#f97316',
  '#ef4444',
  '#ec4899',
  '#a855f7',
  '#64748b',
] as const;

export const DEFAULT_ORG_COLOR = ORG_COLORS[0];

/** What each of {@link ORG_COLORS} is called, for screen readers. */
export const ORG_COLOR_NAMES: Readonly<Record<(typeof ORG_COLORS)[number], string>> = {
  '#6366f1': 'Indigo',
  '#0ea5e9': 'Sky',
  '#14b8a6': 'Teal',
  '#22c55e': 'Green',
  '#eab308': 'Yellow',
  '#f97316': 'Orange',
  '#ef4444': 'Red',
  '#ec4899': 'Pink',
  '#a855f7': 'Purple',
  '#64748b': 'Slate',
};

/** A color's name, or the color itself when it isn't one of {@link ORG_COLORS}. */
export function orgColorName(color: string): string {
  return ORG_COLOR_NAMES[color.toLowerCase() as keyof typeof ORG_COLOR_NAMES] ?? color;
}

export type Organization = {
  id: string;
  name: string;
  /** A six-digit hex color, such as `#6366f1`. */
  color: string;
  /** Holds the `owner` role. Handing the organization on changes it. */
  ownerId: string;
  createdAt: FirestoreTimestamp;
  updatedAt: FirestoreTimestamp;
};

export type OrganizationMember = {
  /** The member's uid, which is also the document's id. */
  id: string;
  /** The member's uid again, so a person's memberships can be found across organizations. */
  uid: string;
  role: OrgRoleId;
  /** Who added them; null for the person who made the organization. */
  addedBy: string | null;
  joinedAt: FirestoreTimestamp;
};

export type OrganizationRole = {
  /** Starts with {@link CUSTOM_ROLE_PREFIX}. */
  id: string;
  name: string;
  permissions: OrgPermission[];
  createdAt: FirestoreTimestamp;
  updatedAt: FirestoreTimestamp;
};

/**
 * Someone added by an address no one has signed in to Board with yet. They
 * join, with this role, when they first sign in with it.
 */
export type OrganizationInvite = {
  /** The address in lower case, which is also the document's id. */
  id: string;
  email: string;
  role: OrgRoleId;
  invitedBy: string;
  createdAt: FirestoreTimestamp;
};

export type CreateOrganizationInput = { name: string; color: string };
export type UpdateOrganizationInput = Partial<CreateOrganizationInput>;
export type RoleInput = { name: string; permissions: OrgPermission[] };

export function isBuiltInRole(role: string): role is BuiltInRoleId {
  return (BUILT_IN_ROLES as readonly string[]).includes(role);
}

/** A custom role's id, from random characters. */
export function customRoleId(random: string): string {
  return `${CUSTOM_ROLE_PREFIX}${random}`;
}

/**
 * What a role lets its holder do: a built-in role's fixed permissions, or a
 * custom role's, keeping only ones Board knows. A role that has since been
 * deleted lets them do nothing.
 */
export function rolePermissions(
  role: OrgRoleId | null | undefined,
  customRoles: readonly Pick<OrganizationRole, 'id' | 'permissions'>[] = [],
): ReadonlySet<OrgPermission> {
  if (!role) return new Set();
  if (isBuiltInRole(role)) return new Set(BUILT_IN_ROLE_INFO[role].permissions);
  const custom = customRoles.find((candidate) => candidate.id === role);
  return new Set(
    (custom?.permissions ?? []).filter((permission): permission is OrgPermission =>
      (ORG_PERMISSIONS as readonly string[]).includes(permission),
    ),
  );
}

/** A role's name: a built-in role's, a custom role's, or "No role" for one since deleted. */
export function roleName(
  role: OrgRoleId,
  customRoles: readonly Pick<OrganizationRole, 'id' | 'name'>[] = [],
): string {
  if (isBuiltInRole(role)) return BUILT_IN_ROLE_INFO[role].name;
  return customRoles.find((candidate) => candidate.id === role)?.name ?? 'No role';
}

/**
 * Whether someone holding `granter` permissions may hand out, or take away, a
 * role with `role` permissions: only when it lets its holder do nothing they
 * can't. No one grants more than they have.
 */
export function canGrant(
  granter: ReadonlySet<OrgPermission>,
  role: ReadonlySet<OrgPermission>,
): boolean {
  return [...role].every((permission) => granter.has(permission));
}

/**
 * The name a person's own organization starts with, from their name or
 * address: "Ada's organization".
 */
export function personalOrganizationName(displayName: string | null, email: string | null): string {
  const first = displayName?.trim().split(/\s+/)[0] || email?.split('@')[0] || '';
  return first ? `${first}'s organization` : 'My organization';
}
