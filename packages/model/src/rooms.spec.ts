import { describe, expect, it } from 'vitest';
import { canManageOffice, officeRoleOf, roomStateAt, type BookingSpan } from './rooms';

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

describe('roomStateAt', () => {
  const span = (start: number, end: number, extra: Partial<BookingSpan> = {}): BookingSpan => ({
    start,
    end,
    checkInDeadline: null,
    checkedIn: false,
    ...extra,
  });

  it('is free all day with no bookings', () => {
    expect(roomStateAt([], 100)).toEqual({
      status: 'free',
      until: null,
      current: null,
      next: null,
    });
  });

  it('is free until the next booking, ignoring finished ones', () => {
    const later = span(200, 300);
    expect(roomStateAt([later, span(0, 50)], 100)).toEqual({
      status: 'free',
      until: 200,
      current: null,
      next: later,
    });
  });

  it('is free the moment a booking ends', () => {
    expect(roomStateAt([span(0, 100)], 100).status).toBe('free');
  });

  it('is busy until the end of back-to-back bookings', () => {
    const now = span(0, 100);
    const next = span(100, 200);
    const gapped = span(250, 300);
    expect(roomStateAt([gapped, next, now], 50)).toEqual({
      status: 'busy',
      until: 200,
      current: now,
      next,
    });
  });

  it('waits for check-in until the deadline, then counts as busy', () => {
    const booking = span(0, 100, { checkInDeadline: 10 });
    expect(roomStateAt([booking], 5)).toEqual({
      status: 'check-in',
      until: 10,
      current: booking,
      next: null,
    });
    expect(roomStateAt([booking], 10).status).toBe('busy');
    expect(roomStateAt([{ ...booking, checkedIn: true }], 5).status).toBe('busy');
  });
});
