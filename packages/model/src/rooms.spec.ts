import { describe, expect, it } from 'vitest';
import {
  canManageOffice,
  canManageRooms,
  facilityOptions,
  namedFacilities,
  officeRoleOf,
  roomFacilities,
  roomStateAt,
  type BookingSpan,
  type OfficeFacilities,
} from './rooms';

const office = {
  ownerId: 'owner',
  memberIds: ['owner', 'admin', 'manager', 'member'],
  adminIds: ['admin'],
  roomManagerIds: ['manager'],
};

describe('officeRoleOf', () => {
  it('names the owner, admins, room managers and members', () => {
    expect(officeRoleOf(office, 'owner')).toBe('owner');
    expect(officeRoleOf(office, 'admin')).toBe('admin');
    expect(officeRoleOf(office, 'manager')).toBe('roomManager');
    expect(officeRoleOf(office, 'member')).toBe('member');
  });

  it('returns null for someone outside the office', () => {
    expect(officeRoleOf(office, 'stranger')).toBeNull();
  });

  it('ignores an admin or room manager entry for someone who is no longer a member', () => {
    expect(officeRoleOf({ ...office, adminIds: ['gone'] }, 'gone')).toBeNull();
    expect(officeRoleOf({ ...office, roomManagerIds: ['gone'] }, 'gone')).toBeNull();
  });

  it('treats an office that has never had a room manager as having none', () => {
    const { roomManagerIds: _, ...older } = office;
    expect(officeRoleOf(older, 'manager')).toBe('member');
  });
});

describe('canManageOffice', () => {
  it('lets the owner and admins run the office, but not room managers or members', () => {
    expect(canManageOffice(office, 'owner')).toBe(true);
    expect(canManageOffice(office, 'admin')).toBe(true);
    expect(canManageOffice(office, 'manager')).toBe(false);
    expect(canManageOffice(office, 'member')).toBe(false);
    expect(canManageOffice(office, 'stranger')).toBe(false);
  });
});

describe('canManageRooms', () => {
  it('lets the owner, admins and room managers set up rooms, but not members', () => {
    expect(canManageRooms(office, 'owner')).toBe(true);
    expect(canManageRooms(office, 'admin')).toBe(true);
    expect(canManageRooms(office, 'manager')).toBe(true);
    expect(canManageRooms(office, 'member')).toBe(false);
    expect(canManageRooms(office, 'stranger')).toBe(false);
  });
});

describe('facilityOptions', () => {
  it("lists the built-in facilities, then the office's own by name", () => {
    const options = facilityOptions({ 'f-b': 'Zoom Room', 'f-a': 'Coffee machine' });
    expect(options[0]).toEqual({ key: 'display', label: 'Display' });
    expect(options.slice(-2)).toEqual([
      { key: 'f-a', label: 'Coffee machine' },
      { key: 'f-b', label: 'Zoom Room' },
    ]);
  });

  it('offers only the built-in ones when the office has none of its own', () => {
    expect(facilityOptions().map(({ key }) => key)).toContain('projector');
    expect(facilityOptions()).toHaveLength(9);
  });

  it('leaves out a stored facility without a name', () => {
    const stored = { 'f-a': 1, 'f-b': 'Zoom Room', 'f-c': '  ', 'f-d': null } as unknown;
    expect(facilityOptions(stored as OfficeFacilities).slice(9)).toEqual([
      { key: 'f-b', label: 'Zoom Room' },
    ]);
  });
});

describe('namedFacilities', () => {
  it('keeps only the facilities with a name, and reads an office that has none', () => {
    expect(namedFacilities({ 'f-a': 2, 'f-b': 'Big TV', 'f-c': '' })).toEqual({ 'f-b': 'Big TV' });
    expect(namedFacilities(undefined)).toEqual({});
    expect(namedFacilities(null)).toEqual({});
    expect(namedFacilities('Zoom Room')).toEqual({});
  });
});

describe('roomFacilities', () => {
  it("gives a room's built-in facilities, then its custom ones, skipping ids the office removed", () => {
    const room = {
      amenities: ['whiteboard', 'display'] as const,
      customFacilities: ['f-z', 'f-gone'],
    };
    expect(
      roomFacilities({ ...room, amenities: [...room.amenities] }, { 'f-z': 'Zoom Room' }),
    ).toEqual([
      { key: 'display', label: 'Display' },
      { key: 'whiteboard', label: 'Whiteboard' },
      { key: 'f-z', label: 'Zoom Room' },
    ]);
  });

  it('reads a room that has never had a custom facility', () => {
    expect(roomFacilities({ amenities: ['phone'] })).toEqual([{ key: 'phone', label: 'Phone' }]);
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
