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
 * - `admin`: runs the office: its members, settings and Google account, its
 *   rooms, and everyone's bookings.
 * - `roomManager`: sets up rooms (their details, facilities, door displays and
 *   calendars) and the office's own facilities, but not members or the office itself.
 * - `member`: sees the rooms and books them.
 */
export type OfficeRole = 'owner' | 'admin' | 'roomManager' | 'member';

export const OFFICE_ROLE_LABELS: Record<OfficeRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  roomManager: 'Room manager',
  member: 'Member',
};

export type Office = {
  id: string;
  name: string;
  ownerId: string;
  /** Everyone who belongs to the office, the owner included. */
  memberIds: string[];
  /** Members who can manage the office. The owner is always an admin and is not listed. */
  adminIds: string[];
  /**
   * Members who set up rooms without running the office. Never an admin or
   * the owner. Absent until someone is first made a room manager.
   */
  roomManagerIds?: string[];
  /** Facilities the office added to the built-in {@link ROOM_AMENITIES}. Absent until the first. */
  facilities?: OfficeFacilities;
  /** IANA time zone, e.g. `Europe/London`. Room schedules and day views use it. */
  timeZone: string;
  /** The Google account whose calendars the rooms use. Written by the functions. */
  google?: OfficeGoogleConnection | null;
  createdAt: FirestoreTimestamp;
  updatedAt: FirestoreTimestamp;
};

/**
 * The Google account an admin connected to an office. Its refresh token is
 * kept apart, where only the functions can read it.
 */
export type OfficeGoogleConnection = {
  email: string;
  /**
   * `reauth_required` once Google stops accepting Board's access (the
   * account was removed, its password changed, or access was withdrawn),
   * until an admin connects again.
   */
  status: 'connected' | 'reauth_required';
  /** The admin who connected it. */
  connectedBy: string;
  connectedAt: FirestoreTimestamp;
};

/** What the connected account may do with a calendar, as Google reports it. */
export type GoogleCalendarAccess = 'owner' | 'writer' | 'reader' | 'freeBusyReader';

/**
 * Access a room's calendar needs. Board reads its events, so a calendar shared
 * as busy times only can't be linked.
 */
export const LINKABLE_CALENDAR_ACCESS: readonly GoogleCalendarAccess[] = [
  'owner',
  'writer',
  'reader',
];

/** A calendar the connected account can see, offered for linking to a room. */
export type GoogleCalendarOption = {
  id: string;
  name: string;
  access: GoogleCalendarAccess;
  /** The account's own calendar. */
  primary: boolean;
  /** A Google Workspace room or other bookable resource. */
  isResource: boolean;
};

/** The Google calendar a room's bookings come from and go to. */
export type RoomCalendarLink = Pick<GoogleCalendarOption, 'id' | 'name' | 'access'>;

/**
 * How much of a booking public surfaces (a door display, the walk-up page) show.
 * - `full`: the meeting title and who booked it.
 * - `organizer`: who booked it, but not the title.
 * - `busy`: only that the room is taken.
 */
export type RoomPrivacy = 'full' | 'organizer' | 'busy';

export const ROOM_PRIVACY_OPTIONS: readonly { value: RoomPrivacy; label: string }[] = [
  { value: 'full', label: 'Meeting title and who booked it' },
  { value: 'organizer', label: 'Who booked it' },
  { value: 'busy', label: 'Only that the room is busy' },
];

export type RoomCheckInPolicy = {
  /** Whether a booking must be checked in, or the room is given back. */
  required: boolean;
  /** Minutes after a booking starts before an unclaimed room is released. */
  releaseAfterMinutes: number;
  /** Minutes before a booking starts that check-in opens. */
  opensMinutesBefore: number;
};

export type WalkUpMinutes = 15 | 30 | 45 | 60;

/** Booking lengths offered at the door. Firestore rules (`isValidRoom`) accept only these. */
export const WALK_UP_MINUTES: readonly WalkUpMinutes[] = [15, 30, 45, 60];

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
  'projector',
  'video-call',
  'speakerphone',
  'screen-sharing',
  'whiteboard',
  'phone',
  'air-conditioning',
  'step-free-access',
] as const;

export type RoomAmenity = (typeof ROOM_AMENITIES)[number];

export const ROOM_AMENITY_LABELS: Record<RoomAmenity, string> = {
  display: 'Display',
  projector: 'Projector',
  'video-call': 'Video calls',
  speakerphone: 'Speakerphone',
  'screen-sharing': 'Wireless screen sharing',
  whiteboard: 'Whiteboard',
  phone: 'Phone',
  'air-conditioning': 'Air conditioning',
  'step-free-access': 'Step-free access',
};

/**
 * An office's own facilities, by id: what it has beyond the built-in
 * {@link ROOM_AMENITIES}, e.g. `{ 'f-3k9x2a': 'Zoom Room' }`. Ids start with
 * `f-`, so they never clash with a built-in one.
 */
export type OfficeFacilities = Record<string, string>;

/**
 * An edit to the office's own facilities: the ones added or renamed, by id,
 * and the ids removed. Facilities it doesn't name are left as they are, so
 * one made meanwhile by someone else survives.
 */
export type OfficeFacilityChanges = { set: OfficeFacilities; removed: string[] };

/** Firestore rules (`isValidOffice`, `isValidRoom`) hold offices and rooms to these. */
export const MAX_OFFICE_FACILITIES = 30;
export const MAX_ROOM_CUSTOM_FACILITIES = 20;
export const MAX_FACILITY_LABEL_LENGTH = 40;

export type Room = {
  id: string;
  name: string;
  /** How many people the room seats. */
  capacity: number;
  /** Where to find it, e.g. "3rd floor". Free text. */
  floor: string | null;
  amenities: RoomAmenity[];
  /**
   * Ids from the office's {@link OfficeFacilities}. An id the office has since
   * removed is ignored. Absent until the room is given one.
   */
  customFacilities?: string[];
  /** Fractional index for the office's room list. */
  order: string;
  privacy: RoomPrivacy;
  checkIn: RoomCheckInPolicy;
  walkUp: RoomWalkUpPolicy;
  /** Keys that let a door display read this room's schedule. Written by the functions. */
  displayKeys?: RoomDisplayKey[];
  /** Bumped to retire every door link and QR code for the room. Written by the functions. */
  doorTokenVersion?: number;
  /** The Google calendar linked to the room. Written by the functions. */
  calendar?: RoomCalendarLink | null;
  createdAt: FirestoreTimestamp;
  updatedAt: FirestoreTimestamp;
};

/** Enough for a few displays per room, and stops runaway key creation. */
export const MAX_DISPLAY_KEYS = 10;

/** What's kept about a display key: never the key itself, which is shown once. */
export type RoomDisplayKey = {
  id: string;
  /** Who it's for, e.g. "Blotch frame by the door". */
  label: string;
  /** The key's last four characters, to tell keys apart. */
  last4: string;
  createdAt: FirestoreTimestamp;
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
  customFacilities: string[];
};

/** Everything an admin sets on a room: its details and how its door behaves. */
export type RoomSettingsInput = CreateRoomInput & {
  privacy: RoomPrivacy;
  checkIn: RoomCheckInPolicy;
  walkUp: RoomWalkUpPolicy;
};

export type UpdateRoomInput = Partial<RoomSettingsInput> & {
  order?: string;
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

type OfficeAccess = Pick<Office, 'ownerId' | 'memberIds' | 'adminIds' | 'roomManagerIds'>;

/** The role `uid` holds in `office`, or `null` when they don't belong to it. */
export function officeRoleOf(office: OfficeAccess, uid: string): OfficeRole | null {
  if (office.ownerId === uid) return 'owner';
  if (!office.memberIds.includes(uid)) return null;
  if (office.adminIds.includes(uid)) return 'admin';
  return office.roomManagerIds?.includes(uid) ? 'roomManager' : 'member';
}

/**
 * Whether `uid` runs the office: its members, settings and Google account,
 * and everyone's bookings.
 */
export function canManageOffice(office: OfficeAccess, uid: string): boolean {
  const role = officeRoleOf(office, uid);
  return role === 'owner' || role === 'admin';
}

/** Whether `uid` can set up the office's rooms and its own facilities. */
export function canManageRooms(office: OfficeAccess, uid: string): boolean {
  const role = officeRoleOf(office, uid);
  return role === 'owner' || role === 'admin' || role === 'roomManager';
}

/**
 * The office's own facilities that have a name. The rules can't check every
 * value in a map, so a stored label that isn't a non-empty string is left out
 * here rather than breaking whatever lists or sorts the facilities.
 */
export function namedFacilities(facilities: unknown): OfficeFacilities {
  if (typeof facilities !== 'object' || facilities === null) return {};
  return Object.fromEntries(
    Object.entries(facilities).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== '',
    ),
  );
}

/** A facility a room can have: built-in (keyed by name) or one of the office's own (by id). */
export type FacilityOption = { key: string; label: string };

/**
 * Every facility a room in the office can have: the built-in ones in their
 * usual order, then the office's own by name.
 */
export function facilityOptions(facilities: OfficeFacilities = {}): FacilityOption[] {
  const custom = Object.entries(namedFacilities(facilities))
    .map(([key, label]) => ({ key, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return [...ROOM_AMENITIES.map((key) => ({ key, label: ROOM_AMENITY_LABELS[key] })), ...custom];
}

/**
 * What a room has, as facility options: built-in ones first, then the office's
 * own. Ids the office has since removed are left out.
 */
export function roomFacilities(
  room: Pick<Room, 'amenities' | 'customFacilities'>,
  facilities: OfficeFacilities = {},
): FacilityOption[] {
  const keys = new Set<string>([...room.amenities, ...(room.customFacilities ?? [])]);
  return facilityOptions(facilities).filter(({ key }) => keys.has(key));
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

/**
 * Someone asked to a meeting: a member of the office, by their profile, or a
 * guest known only by email, whose `uid` is null and whose name is the address.
 */
export type BookingAttendee = {
  uid: string | null;
  name: string;
  email: string | null;
};

/** Someone to ask to a meeting: a member of the office by id, or anyone by email. */
export type AttendeeInput = { uid: string } | { email: string };

/** The most people one meeting can list. */
export const MAX_BOOKING_ATTENDEES = 50;
/** The longest a meeting's description can be, in characters. */
export const MAX_BOOKING_DESCRIPTION_LENGTH = 5000;

export type Booking = {
  id: string;
  roomId: string;
  /** Empty when the organizer didn't give one. */
  title: string;
  /** Markdown: what the meeting is about. Absent or empty when there's none. */
  description?: string;
  organizer: BookingOrganizer;
  /** Who's asked to the meeting, in the order they were added. */
  attendees?: BookingAttendee[];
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
  /**
   * The Google Calendar event it mirrors, for a room linked to a calendar:
   * the event a `google` booking came from, or the one Board wrote for its own.
   */
  google?: BookingGoogleLink | null;
  /** Board tasks the meeting is about. */
  agenda?: BookingAgenda | null;
  /** Tasks created from the meeting, oldest first. */
  actionItems?: MeetingActionItem[];
  createdBy: string;
  createdAt: FirestoreTimestamp;
  updatedAt: FirestoreTimestamp;
};

/**
 * A Board task a meeting links to. The title is copied when the link is made,
 * so door displays and office members who can't open the board see it without
 * reading the task.
 */
export type MeetingTask = { taskId: string; title: string };

export type BookingAgenda = {
  boardId: string;
  /** In the order they'll be discussed. */
  items: MeetingTask[];
  /** Show the items on the room's door displays, if its privacy setting shows titles. */
  showOnDisplay: boolean;
};

export type MeetingActionItem = MeetingTask & { boardId: string };

/** Enough for a meeting, and short enough for a door display. */
export const MAX_AGENDA_TASKS = 10;
/** The most action items one meeting can collect. */
export const MAX_ACTION_ITEMS = 30;

/** What someone picks for a meeting's agenda. */
export type AgendaInput = { boardId: string; taskIds: string[]; showOnDisplay: boolean };

/** New tasks to add to a board for a meeting's action items. */
export type ActionItemsInput = {
  /** Null for the board of the meeting's agenda. */
  boardId: string | null;
  /** A list's id or name; null for the board's first list. */
  list: string | null;
  titles: string[];
};

export type BookingGoogleLink = {
  calendarId: string;
  eventId: string;
  /**
   * When the sync last copied a change made in Google onto the booking, in
   * epoch milliseconds. A write that changes it came from Google, so Board
   * doesn't send it back.
   */
  syncedAt?: number;
  /**
   * When the sync closed a `google` booking because its event stopped
   * taking the room, in epoch milliseconds. The sync brings back a booking
   * it closed if the event returns; one ended or released in Board stays so.
   */
  closedAt?: number;
};

/** Calendars Board can add its own bookings to. */
export const WRITABLE_CALENDAR_ACCESS: readonly GoogleCalendarAccess[] = ['owner', 'writer'];

/** Requests to the `roomsBooking` callable. Times are epoch milliseconds. */
export type RoomsBookingRequest =
  | {
      action: 'create';
      officeId: string;
      roomId: string;
      title: string;
      start: number;
      end: number;
      description?: string;
      attendees?: AttendeeInput[];
    }
  | { action: 'cancel'; officeId: string; bookingId: string }
  | { action: 'extend'; officeId: string; bookingId: string; end: number }
  /**
   * Moves or resizes a booking. A `title`, `description` or `attendees` given
   * replaces what it had; one left out stays as it was.
   */
  | {
      action: 'update';
      officeId: string;
      bookingId: string;
      start: number;
      end: number;
      title?: string;
      description?: string;
      attendees?: AttendeeInput[];
    }
  | { action: 'end'; officeId: string; bookingId: string }
  | { action: 'checkIn'; officeId: string; bookingId: string }
  | { action: 'setAgenda'; officeId: string; bookingId: string; agenda: AgendaInput | null }
  | ({ action: 'captureActionItems'; officeId: string; bookingId: string } & ActionItemsInput);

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

// --- Door displays and walk-up ----------------------------------------------

/** Display keys start with this, so they're recognizable if leaked. */
export const DISPLAY_KEY_PREFIX = 'bdk_';
/** A key that returns made-up bookings, for previews in Blotch's widget studio. */
export const DEMO_DISPLAY_KEY = 'bdk_demo';

/** A booking as public surfaces show it, after the room's privacy setting. Times in epoch milliseconds. */
export type PublicBooking = {
  start: number;
  end: number;
  /** Null unless the room's privacy is `full` (or the booking has no title). */
  title: string | null;
  /** Null when the room's privacy is `busy`. */
  organizer: string | null;
  checkedIn: boolean;
  checkInDeadline: number | null;
  /**
   * The titles of the meeting's agenda. Empty unless the room's privacy is
   * `full` and the organizer chose to show the agenda on the door.
   */
  agenda: string[];
};

/**
 * One stretch of time in which the room's status doesn't change. A display
 * rendered ahead of time picks the stretch it will be shown in.
 */
export type RoomTimelineEntry = {
  from: number;
  status: RoomState['status'];
  /** When the status next changes for good: the end of a run of meetings, a check-in deadline… */
  until: number | null;
  /** Index into `bookings` of the meeting on now, if any. */
  current: number | null;
  /** Index into `bookings` of the next meeting to start, if any. */
  next: number | null;
};

/** `GET /api/v1/rooms/display`: everything a door display needs. */
export type RoomDisplayPayload = {
  v: 1;
  generatedAt: number;
  room: { name: string; timeZone: string; capacity: number; checkInRequired: boolean };
  /** The span the bookings cover: from an hour ago to the end of tomorrow's first day boundary. */
  window: { start: number; end: number };
  bookings: PublicBooking[];
  timeline: RoomTimelineEntry[];
  /** The walk-up page, for a QR code. Changes daily, so photos of it stop working. */
  actionUrl: string;
  /** How long until the payload is worth fetching again, if nothing changes sooner. */
  refreshAfterSeconds: number;
};

/** The error body every API failure carries, since some clients can't see the HTTP status. */
export type RoomApiError = {
  error: { code: 'invalid_key' | 'rate_limited' | 'not_found' | 'server_error'; message: string };
};

/** Requests to the `roomsAdmin` callable, for office admins. */
export type RoomsAdminRequest =
  | { action: 'createDisplayKey'; officeId: string; roomId: string; label: string }
  | { action: 'revokeDisplayKey'; officeId: string; roomId: string; keyId: string }
  | { action: 'getDoorLink'; officeId: string; roomId: string }
  | { action: 'rotateDoorLinks'; officeId: string; roomId: string }
  | { action: 'startGoogleConnect'; officeId: string }
  | { action: 'disconnectGoogle'; officeId: string }
  | { action: 'listGoogleCalendars'; officeId: string }
  | { action: 'linkCalendar'; officeId: string; roomId: string; calendarId: string }
  | { action: 'unlinkCalendar'; officeId: string; roomId: string };

export type CreateDisplayKeyResult = { keyId: string; key: string };
export type DoorLinkResult = { url: string };
/** Where to send the admin to sign in to Google. */
export type GoogleConnectResult = { url: string };
export type GoogleCalendarsResult = { calendars: GoogleCalendarOption[] };

/**
 * How connecting a Google account ended, in the `google` query parameter of
 * the office page Google sends the admin back to.
 */
export type GoogleConnectOutcome =
  'connected' | 'denied' | 'scopes' | 'expired' | 'forbidden' | 'error';

/** A booking on the walk-up page. */
export type WalkUpBooking = PublicBooking & {
  id: string;
  /** Booked at the door, so the door can also extend or end it. */
  walkUp: boolean;
};

export type WalkUpStatus = {
  room: {
    name: string;
    capacity: number;
    floor: string | null;
    timeZone: string;
    checkInRequired: boolean;
  };
  now: number;
  /** What's on now and later today. */
  bookings: WalkUpBooking[];
  status: RoomState['status'];
  until: number | null;
  /** Index into `bookings` of the meeting on now. */
  current: number | null;
  /** Index into `bookings` of the meeting someone can check in to now. */
  checkIn: number | null;
  /** Booking lengths, in minutes, that fit before the next meeting. Empty when you can't book here. */
  bookOptions: number[];
  /** Walk-up booking is on, but only for office members who sign in. */
  signInToBook: boolean;
};

/** Requests to the `roomsWalkUp` callable. `token` comes from the door link. */
export type RoomsWalkUpRequest = { officeId: string; roomId: string; token: string } & (
  | { action: 'status' }
  | { action: 'book'; minutes: number; name?: string }
  | { action: 'checkIn'; bookingId: string }
  | { action: 'extend'; bookingId: string }
  | { action: 'end'; bookingId: string }
);
