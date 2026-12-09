import type { FirestoreTimestamp } from './index';

/**
 * Meeting rooms. Rooms belong to an {@link Office}: a shared space with its own
 * members, separate from boards, so a company's rooms aren't tied to any one
 * project board.
 *
 * Firestore layout:
 * - `offices/{officeId}`: {@link Office}
 * - `offices/{officeId}/rooms/{roomId}`: {@link Room}
 */

/**
 * A member's role in an office.
 * - `owner`: everything an admin can do, plus deleting the office and choosing admins.
 * - `admin`: manages rooms and members.
 * - `member`: sees the rooms and books them.
 */
export type OfficeRole = 'owner' | 'admin' | 'member';

export type Office = {
  id: string;
  name: string;
  ownerId: string;
  /** Everyone who belongs to the office, the owner included. */
  memberIds: string[];
  /** Members who can manage the office. The owner is always an admin and is not listed. */
  adminIds: string[];
  /** IANA time zone, e.g. `Europe/London`. Room schedules and day views use it. */
  timeZone: string;
  createdAt: FirestoreTimestamp;
  updatedAt: FirestoreTimestamp;
};

/**
 * How much of a booking public surfaces (a door display, the walk-up page) show.
 * - `full`: the meeting title and who booked it.
 * - `organizer`: who booked it, but not the title.
 * - `busy`: only that the room is taken.
 */
export type RoomPrivacy = 'full' | 'organizer' | 'busy';

export type RoomCheckInPolicy = {
  /** Whether a booking must be checked in, or the room is given back. */
  required: boolean;
  /** Minutes after a booking starts before an unclaimed room is released. */
  releaseAfterMinutes: number;
  /** Minutes before a booking starts that check-in opens. */
  opensMinutesBefore: number;
};

export type WalkUpMinutes = 15 | 30 | 45 | 60;

export type RoomWalkUpPolicy = {
  /** Whether people at the door can book the room on the spot. */
  enabled: boolean;
  /** Whether that works without signing in to Board. */
  anonymous: boolean;
  /** The longest booking that can be made at the door. */
  maxMinutes: WalkUpMinutes;
};

/** Firestore rules (`isValidRoom`) accept only these, so keep the two lists in step. */
export const ROOM_AMENITIES = [
  'display',
  'video-call',
  'whiteboard',
  'phone',
  'step-free-access',
] as const;

export type RoomAmenity = (typeof ROOM_AMENITIES)[number];

export const ROOM_AMENITY_LABELS: Record<RoomAmenity, string> = {
  display: 'Display',
  'video-call': 'Video calls',
  whiteboard: 'Whiteboard',
  phone: 'Phone',
  'step-free-access': 'Step-free access',
};

export type Room = {
  id: string;
  name: string;
  /** How many people the room seats. */
  capacity: number;
  /** Where to find it, e.g. "3rd floor". Free text. */
  floor: string | null;
  amenities: RoomAmenity[];
  /** Fractional index for the office's room list. */
  order: string;
  privacy: RoomPrivacy;
  checkIn: RoomCheckInPolicy;
  walkUp: RoomWalkUpPolicy;
  createdAt: FirestoreTimestamp;
  updatedAt: FirestoreTimestamp;
};

export type CreateOfficeInput = {
  name: string;
  timeZone: string;
};

export type UpdateOfficeInput = Partial<CreateOfficeInput>;

export type CreateRoomInput = {
  name: string;
  capacity: number;
  floor: string | null;
  amenities: RoomAmenity[];
};

export type UpdateRoomInput = Partial<CreateRoomInput> & {
  order?: string;
  privacy?: RoomPrivacy;
  checkIn?: RoomCheckInPolicy;
  walkUp?: RoomWalkUpPolicy;
};

/** New rooms show who booked them but not the meeting title, until an admin decides otherwise. */
export const DEFAULT_ROOM_PRIVACY: RoomPrivacy = 'organizer';

export const DEFAULT_ROOM_CHECK_IN: RoomCheckInPolicy = {
  required: false,
  releaseAfterMinutes: 10,
  opensMinutesBefore: 5,
};

export const DEFAULT_ROOM_WALK_UP: RoomWalkUpPolicy = {
  enabled: true,
  anonymous: false,
  maxMinutes: 60,
};

/** The role `uid` holds in `office`, or `null` when they don't belong to it. */
export function officeRoleOf(
  office: Pick<Office, 'ownerId' | 'memberIds' | 'adminIds'>,
  uid: string,
): OfficeRole | null {
  if (office.ownerId === uid) return 'owner';
  if (!office.memberIds.includes(uid)) return null;
  return office.adminIds.includes(uid) ? 'admin' : 'member';
}

/** Whether `uid` can manage the office's rooms and members. */
export function canManageOffice(
  office: Pick<Office, 'ownerId' | 'memberIds' | 'adminIds'>,
  uid: string,
): boolean {
  const role = officeRoleOf(office, uid);
  return role === 'owner' || role === 'admin';
}

// --- Bookings ---------------------------------------------------------------
// `offices/{officeId}/bookings/{bookingId}`. Bookings sit under the office
// rather than each room, so the office's live status is one query. Only the
// functions write them, so overlap checks can't be skipped.

/** The longest a single booking can be. */
export const MAX_BOOKING_MINUTES = 12 * 60;

/**
 * - `confirmed`: the room is held.
 * - `cancelled`: called off before it started.
 * - `released`: nobody checked in in time, so the room was given back.
 * - `ended`: finished early; `end` moved to when that happened.
 */
export type BookingStatus = 'confirmed' | 'cancelled' | 'released' | 'ended';

/** Where a booking was made. */
export type BookingSource = 'board' | 'walk-up' | 'google';

export type BookingOrganizer = {
  /** The Board user, or null for someone booking at the door without signing in. */
  uid: string | null;
  name: string;
  email: string | null;
};

export type Booking = {
  id: string;
  roomId: string;
  /** Empty when the organizer didn't give one. */
  title: string;
  organizer: BookingOrganizer;
  start: FirestoreTimestamp;
  end: FirestoreTimestamp;
  status: BookingStatus;
  source: BookingSource;
  /**
   * When the room is given back unless someone checks in. Null when the room
   * doesn't need check-in, or once someone has.
   */
  checkInDeadline: FirestoreTimestamp | null;
  checkedInAt: FirestoreTimestamp | null;
  /** When it was ended early, released or cancelled. */
  endedAt: FirestoreTimestamp | null;
  createdBy: string;
  createdAt: FirestoreTimestamp;
  updatedAt: FirestoreTimestamp;
};

/** Requests to the `roomsBooking` callable. Times are epoch milliseconds. */
export type RoomsBookingRequest =
  | {
      action: 'create';
      officeId: string;
      roomId: string;
      title: string;
      start: number;
      end: number;
    }
  | { action: 'cancel'; officeId: string; bookingId: string }
  | { action: 'extend'; officeId: string; bookingId: string; end: number }
  | { action: 'end'; officeId: string; bookingId: string }
  | { action: 'checkIn'; officeId: string; bookingId: string };

export type RoomsBookingResult = { bookingId: string };

/** The parts of a booking that decide whether a room is free. Times are epoch milliseconds. */
export type BookingSpan = {
  start: number;
  end: number;
  checkInDeadline: number | null;
  checkedIn: boolean;
};

/**
 * - `free`: nothing on. `until` is when the next booking starts, or null.
 * - `busy`: a booking is on. `until` is when the room is next free, across
 *   back-to-back bookings.
 * - `check-in`: a booking is on but nobody has checked in. `until` is when it
 *   will be released.
 */
export type RoomState<T extends BookingSpan = BookingSpan> =
  | { status: 'free'; until: number | null; current: null; next: T | null }
  | { status: 'busy'; until: number; current: T; next: T | null }
  | { status: 'check-in'; until: number; current: T; next: T | null };

/**
 * Whether a room is free at `at`, given its bookings that still hold it
 * (confirmed ones). Pure, so a display rendered ahead of time can work out
 * what to show at the moment it appears.
 */
export function roomStateAt<T extends BookingSpan>(
  bookings: readonly T[],
  at: number,
): RoomState<T> {
  const sorted = [...bookings].filter((b) => b.end > at).sort((a, b) => a.start - b.start);
  const current = sorted.find((b) => b.start <= at) ?? null;
  const next = sorted.find((b) => b.start > at) ?? null;
  if (!current) return { status: 'free', until: next?.start ?? null, current: null, next };

  if (current.checkInDeadline !== null && !current.checkedIn && at < current.checkInDeadline) {
    return { status: 'check-in', until: current.checkInDeadline, current, next };
  }

  let until = current.end;
  for (const booking of sorted) {
    if (booking.start <= until && booking.end > until) until = booking.end;
  }
  return { status: 'busy', until, current, next };
}
