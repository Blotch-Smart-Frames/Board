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
