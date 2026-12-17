import type { Booking } from '../../../shared/types/board';

/** What the person looking may do to a booking. */
export type BookingAccess = {
  /** They booked it, or their role manages everyone's bookings. */
  canChange: boolean;
  /** They can change its times and title: a Board booking that isn't over. */
  canEdit: boolean;
  /** They can move its start too: it hasn't started yet. */
  canMove: boolean;
};

/**
 * The same rules the `roomsBooking` callable applies. A meeting from Google
 * Calendar is changed there, and one that's on now keeps its start.
 */
export function bookingAccess(
  booking: Booking,
  viewer: { userId: string | null; canManageBookings: boolean; now: number },
): BookingAccess {
  const canChange = viewer.canManageBookings || booking.organizer.uid === viewer.userId;
  const canEdit =
    canChange &&
    booking.status === 'confirmed' &&
    booking.source !== 'google' &&
    booking.end.toMillis() > viewer.now;
  return { canChange, canEdit, canMove: canEdit && booking.start.toMillis() > viewer.now };
}
