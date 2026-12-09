import { describe, expect, it } from 'vitest';
import { canManageOffice, officeRoleOf } from './rooms';

const office = { ownerId: 'owner', memberIds: ['owner', 'admin', 'member'], adminIds: ['admin'] };

describe('officeRoleOf', () => {
  it('names the owner, admins and members', () => {
    expect(officeRoleOf(office, 'owner')).toBe('owner');
    expect(officeRoleOf(office, 'admin')).toBe('admin');
    expect(officeRoleOf(office, 'member')).toBe('member');
  });

  it('returns null for someone outside the office', () => {
    expect(officeRoleOf(office, 'stranger')).toBeNull();
  });

  it('ignores an admin entry for someone who is no longer a member', () => {
    expect(officeRoleOf({ ...office, adminIds: ['gone'] }, 'gone')).toBeNull();
  });
});

describe('canManageOffice', () => {
  it('lets the owner and admins manage the office, but not members', () => {
    expect(canManageOffice(office, 'owner')).toBe(true);
    expect(canManageOffice(office, 'admin')).toBe(true);
    expect(canManageOffice(office, 'member')).toBe(false);
    expect(canManageOffice(office, 'stranger')).toBe(false);
  });
});
