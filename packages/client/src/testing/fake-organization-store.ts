/**
 * A stand-in for OrganizationStore in component specs: the same signals,
 * writable, with permissions worked out from the role as the store does.
 */
import { computed, signal } from '@angular/core';
import type { OrgPerson } from '../app/core/organization/organization.store';
import {
  roleName,
  rolePermissions,
  type Organization,
  type OrganizationInvite,
  type OrganizationRole,
  type OrgPermission,
  type OrgRoleId,
} from '../app/shared/types/board';

export const acme = {
  id: 'acme',
  name: 'Acme',
  color: '#ef4444',
  ownerId: 'olive',
} as Organization;

export function customRole(id: string, name: string, permissions: OrgPermission[]) {
  return { id, name, permissions } as OrganizationRole;
}

export function person(
  id: string,
  name: string,
  role: OrgRoleId,
  customRoles: readonly OrganizationRole[] = [],
): OrgPerson {
  return {
    id,
    name,
    email: `${id}@example.com`,
    photoURL: null,
    role,
    roleName: roleName(role, customRoles),
  };
}

export function invite(email: string, role: OrgRoleId, invitedBy: string) {
  return { id: email, email, role, invitedBy } as OrganizationInvite;
}

export function fakeOrganizationStore({
  me = 'olive',
  role = 'owner' as OrgRoleId | null,
  org = acme as Organization | null,
  members = [] as OrgPerson[],
  customRoles = [] as OrganizationRole[],
  invites = [] as OrganizationInvite[] | undefined,
  organizationCount = 2,
} = {}) {
  const userId = signal<string | null>(me);
  const currentOrg = signal<Organization | null>(org);
  const roleSignal = signal<OrgRoleId | null>(role);
  const customRolesSignal = signal<OrganizationRole[]>(customRoles);
  const permissions = computed(() => rolePermissions(roleSignal(), customRolesSignal()));
  const membersSignal = signal<OrgPerson[]>(members);
  return {
    userId,
    organizations: signal<Organization[] | undefined>(org ? [org] : []),
    currentOrg,
    currentOrgId: computed(() => currentOrg()?.id ?? null),
    role: roleSignal,
    isOwner: computed(() => roleSignal() === 'owner'),
    canSwitch: signal(organizationCount > 1),
    customRoles: customRolesSignal,
    permissions,
    can: (permission: OrgPermission) => permissions().has(permission),
    members: membersSignal,
    membersLoaded: signal(true),
    memberIds: computed(() => new Set(membersSignal().map((member) => member.id))),
    invites: signal<OrganizationInvite[] | undefined>(invites),
  };
}

export type FakeOrganizationStore = ReturnType<typeof fakeOrganizationStore>;
