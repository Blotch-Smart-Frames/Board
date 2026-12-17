import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_ROLE_INFO,
  ORG_COLORS,
  ORG_COLOR_NAMES,
  ORG_PERMISSIONS,
  ORG_PERMISSION_GROUPS,
  ORG_PERMISSION_INFO,
  canGrant,
  customRoleId,
  isBuiltInRole,
  orgColorName,
  personalOrganizationName,
  roleName,
  rolePermissions,
  type OrgPermission,
} from './organizations';

const customRoles = [
  { id: 'r-contractor', name: 'Contractor', permissions: ['rooms.book'] as OrgPermission[] },
];

describe('rolePermissions', () => {
  it('gives owners and admins every permission', () => {
    expect([...rolePermissions('owner')]).toEqual([...ORG_PERMISSIONS]);
    expect([...rolePermissions('admin')]).toEqual([...ORG_PERMISSIONS]);
  });

  it('gives room managers and members their fixed permissions', () => {
    expect(rolePermissions('roomManager').has('rooms.manage')).toBe(true);
    expect(rolePermissions('member').has('rooms.manage')).toBe(false);
    expect(rolePermissions('member').has('boards.create')).toBe(true);
  });

  it("reads a custom role's permissions, keeping only ones Board knows", () => {
    const roles = [{ id: 'r-x', permissions: ['rooms.book', 'rockets.launch'] as OrgPermission[] }];
    expect([...rolePermissions('r-x', roles)]).toEqual(['rooms.book']);
  });

  it('gives nothing to no role, or a custom role since deleted', () => {
    expect(rolePermissions(null).size).toBe(0);
    expect(rolePermissions(undefined).size).toBe(0);
    expect(rolePermissions('r-gone', customRoles).size).toBe(0);
    expect(rolePermissions('r-gone').size).toBe(0);
  });
});

describe('roleName', () => {
  it('names built-in and custom roles, and a deleted one as having none', () => {
    expect(roleName('roomManager')).toBe('Room manager');
    expect(roleName('r-contractor', customRoles)).toBe('Contractor');
    expect(roleName('r-gone', customRoles)).toBe('No role');
    expect(roleName('r-gone')).toBe('No role');
  });
});

describe('canGrant', () => {
  it('lets someone grant a role that holds nothing they lack', () => {
    expect(canGrant(rolePermissions('admin'), rolePermissions('member'))).toBe(true);
    expect(canGrant(rolePermissions('member'), rolePermissions('member'))).toBe(true);
  });

  it('refuses a role with a permission the granter lacks', () => {
    expect(canGrant(rolePermissions('member'), rolePermissions('roomManager'))).toBe(false);
  });
});

describe('isBuiltInRole and customRoleId', () => {
  it('tells built-in roles from custom ones', () => {
    expect(isBuiltInRole('admin')).toBe(true);
    expect(isBuiltInRole(customRoleId('abc'))).toBe(false);
    expect(customRoleId('abc')).toBe('r-abc');
  });
});

describe('personalOrganizationName', () => {
  it('names it for the first name, else the address, else generically', () => {
    expect(personalOrganizationName('Ada Lovelace', 'ada@example.com')).toBe("Ada's organization");
    expect(personalOrganizationName('  ', 'grace@example.com')).toBe("grace's organization");
    expect(personalOrganizationName(null, null)).toBe('My organization');
  });
});

describe('permission catalog', () => {
  it('describes and groups every permission exactly once', () => {
    expect(Object.keys(ORG_PERMISSION_INFO).sort()).toEqual([...ORG_PERMISSIONS].sort());
    const grouped = ORG_PERMISSION_GROUPS.flatMap((group) => group.permissions);
    expect([...grouped].sort()).toEqual([...ORG_PERMISSIONS].sort());
  });

  it('keeps every built-in role within the catalog', () => {
    for (const role of Object.values(BUILT_IN_ROLE_INFO)) {
      for (const permission of role.permissions) expect(ORG_PERMISSIONS).toContain(permission);
    }
  });
});

describe('orgColorName', () => {
  it('names every color an organization can pick, whatever its case', () => {
    expect(Object.keys(ORG_COLOR_NAMES).sort()).toEqual([...ORG_COLORS].sort());
    expect(orgColorName('#6366f1')).toBe('Indigo');
    expect(orgColorName('#EF4444')).toBe('Red');
  });

  it('gives back a color it has no name for', () => {
    expect(orgColorName('#123456')).toBe('#123456');
  });
});
