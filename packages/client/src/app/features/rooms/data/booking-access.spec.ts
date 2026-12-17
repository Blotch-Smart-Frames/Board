import type { Booking, BookingStatus } from '../../../shared/types/board';
import { bookingAccess } from './booking-access';

const NOW = Date.UTC(2026, 9, 13, 9, 0);
const MINUTE = 60_000;
const ts = (millis: number) => ({ toMillis: () => millis });

function booking(
  startMinutes: number,
  endMinutes: number,
  fields: { status?: BookingStatus; source?: Booking['source']; organizer?: string } = {},
): Booking {
  return {
    id: 'b1',
    organizer: { uid: fields.organizer ?? 'alice', name: 'Alice', email: null },
    start: ts(NOW + startMinutes * MINUTE),
    end: ts(NOW + endMinutes * MINUTE),
    status: fields.status ?? 'confirmed',
    source: fields.source ?? 'board',
  } as unknown as Booking;
}

const alice = { userId: 'alice', canManageBookings: false, now: NOW };

describe('bookingAccess', () => {
  it('lets the organizer edit and move a booking that has yet to start', () => {
    expect(bookingAccess(booking(30, 60), alice)).toEqual({
      canChange: true,
      canEdit: true,
      canMove: true,
    });
  });

  it('keeps the start of a meeting that is on now', () => {
    expect(bookingAccess(booking(-10, 20), alice)).toEqual({
      canChange: true,
      canEdit: true,
      canMove: false,
    });
  });

  it("lets admins change anyone's booking, and nobody else", () => {
    const bobs = booking(30, 60, { organizer: 'bob' });
    expect(bookingAccess(bobs, alice).canChange).toBe(false);
    expect(bookingAccess(bobs, { ...alice, canManageBookings: true }).canEdit).toBe(true);
    expect(bookingAccess(bobs, { ...alice, userId: null }).canEdit).toBe(false);
  });

  it('leaves meetings that are over, called off or from Google alone', () => {
    expect(bookingAccess(booking(-60, 0), alice)).toEqual({
      canChange: true,
      canEdit: false,
      canMove: false,
    });
    expect(bookingAccess(booking(-60, 30, { status: 'ended' }), alice).canEdit).toBe(false);
    expect(bookingAccess(booking(30, 60, { status: 'cancelled' }), alice).canEdit).toBe(false);
    const google = bookingAccess(booking(30, 60, { source: 'google' }), alice);
    expect(google).toEqual({ canChange: true, canEdit: false, canMove: false });
  });
});
