import { Injectable, LOCALE_ID, computed, inject, resource } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { interval, map } from 'rxjs';
import {
  Timestamp,
  collection,
  doc,
  orderBy,
  query,
  where,
  type DocumentReference,
  type Query,
  type QueryConstraint,
} from 'firebase/firestore';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import { AuthStore } from '../../../core/auth/auth.store';
import { OfficeService } from '../../../core/services/office.service';
import { RoomsBookingService } from '../../../core/services/rooms-booking.service';
import { UserService } from '../../../core/services/user.service';
import { collectionSignal, docSignal } from '../../../core/interop/signal-interop';
import { getOrderAtEnd } from '../../../shared/utils/ordering';
import {
  addDays,
  dayKeyAt,
  dayKeyBounds,
  facilityOptions,
  namedFacilities,
  officeRoleOf,
  type ActionItemsInput,
  type AgendaInput,
  type AttendeeInput,
  type Booking,
  type RoomSettingsInput,
  type Office,
  type OfficeFacilities,
  type OfficeFacilityChanges,
  type OfficeRole,
  type Room,
  type UpdateOfficeInput,
  type UpdateRoomInput,
} from '../../../shared/types/board';
import {
  LOOK_BACK_MS,
  roomStatuses,
  STATUS_UNAVAILABLE,
  timeFormatter,
  type RoomStatus,
} from './room-time';
import { browserTimeZone } from './time-zones';
import type { AttendeeChoice } from './attendees';

/** How often room statuses are worked out again. */
export const CLOCK_TICK_MS = 30_000;

/** A new booking's details. Times are epoch milliseconds. */
export type NewBooking = {
  title: string;
  start: number;
  end: number;
  description?: string;
  attendees?: AttendeeInput[];
};

/** A change to a booking: new times, and any details given. */
export type BookingChange = Omit<NewBooking, 'title'> & { title?: string };

export type OfficeMember = {
  id: string;
  name: string;
  email: string;
  photoURL: string | null;
  role: OfficeRole;
};

const ROLE_RANK: Record<OfficeRole, number> = { owner: 0, admin: 1, roomManager: 2, member: 3 };

/**
 * Live data for the office on the current route (`rooms/:officeId`): the
 * office, its rooms and its members, plus the signed-in user's role in it.
 * Provided by the rooms page so its listeners close when you leave.
 */
@Injectable()
export class OfficeStore {
  private readonly db = inject(FIRESTORE_DB);
  private readonly route = inject(ActivatedRoute);
  private readonly authStore = inject(AuthStore);
  private readonly officeService = inject(OfficeService);
  private readonly bookingService = inject(RoomsBookingService);
  private readonly userService = inject(UserService);
  private readonly locale = inject(LOCALE_ID);

  readonly officeId = toSignal(this.route.paramMap.pipe(map((params) => params.get('officeId'))), {
    initialValue: null,
  });

  /** The room whose schedule is open (`rooms/:officeId/:roomId`), if any. */
  readonly roomId = toSignal(this.route.paramMap.pipe(map((params) => params.get('roomId'))), {
    initialValue: null,
  });

  /** The time now, updated every {@link CLOCK_TICK_MS}, so statuses change on their own. */
  readonly now = toSignal(interval(CLOCK_TICK_MS).pipe(map(() => Date.now())), {
    initialValue: Date.now(),
  });

  readonly currentUserId = computed(() => this.authStore.user()?.uid ?? null);

  private readonly officeRef = computed<DocumentReference | null>(() => {
    const officeId = this.officeId();
    return officeId ? doc(this.db, 'offices', officeId) : null;
  });

  private readonly roomsQuery = computed<Query | null>(() => {
    const officeId = this.officeId();
    return officeId
      ? query(collection(this.db, 'offices', officeId, 'rooms'), orderBy('order'))
      : null;
  });

  /** `undefined` while loading, `null` when it doesn't exist or you can't see it. */
  readonly office = docSignal<Office>(() => this.officeRef());
  readonly rooms = collectionSignal<Room>(() => this.roomsQuery());

  readonly role = computed<OfficeRole | null>(() => {
    const office = this.office();
    const userId = this.currentUserId();
    return office && userId ? officeRoleOf(office, userId) : null;
  });

  /** Runs the office: its members, settings and Google account, and everyone's bookings. */
  readonly canManage = computed(() => this.role() === 'owner' || this.role() === 'admin');
  /** Sets up rooms (their details, door displays and calendars) and the office's facilities. */
  readonly canManageRooms = computed(() => this.canManage() || this.role() === 'roomManager');

  /** The office's own facilities, by id, leaving out any stored without a name. */
  readonly facilities = computed<OfficeFacilities>(() =>
    namedFacilities(this.office()?.facilities),
  );
  /** Every facility a room can have: the built-in ones, then the office's own. */
  readonly facilityOptions = computed(() => facilityOptions(this.facilities()));

  /** Room times are in the office's zone, wherever the person looking is. */
  readonly timeZone = computed(() => this.office()?.timeZone ?? browserTimeZone());
  /** Today in the office, as `YYYY-MM-DD`. */
  readonly today = computed(() => dayKeyAt(this.timeZone(), this.now()));
  readonly formatTime = computed(() => timeFormatter(this.locale, this.timeZone()));

  // A boolean, so the bookings listener isn't restarted each time the office changes.
  private readonly officeLoaded = computed(() => !!this.office());

  /**
   * Bookings that overlap the `days` days from `firstDay` in the office, for
   * one room or all of them. Null until the office (and so its time zone) has loaded.
   */
  bookingsQuery(firstDay: string, days: number, roomId?: string): Query | null {
    const officeId = this.officeId();
    if (!officeId || !this.officeLoaded()) return null;
    const zone = this.timeZone();
    const start = dayKeyBounds(firstDay, zone).start;
    const end = dayKeyBounds(addDays(firstDay, days - 1), zone).end;
    const constraints: QueryConstraint[] = [
      where('start', '>=', Timestamp.fromMillis(start - LOOK_BACK_MS)),
      where('start', '<', Timestamp.fromMillis(end)),
      orderBy('start'),
    ];
    if (roomId) constraints.unshift(where('roomId', '==', roomId));
    return query(collection(this.db, 'offices', officeId, 'bookings'), ...constraints);
  }

  /** Bookings that overlap `dayKey`, for one room or all of them. */
  dayBookingsQuery(dayKey: string, roomId?: string): Query | null {
    return this.bookingsQuery(dayKey, 1, roomId);
  }

  /** Today's bookings across the office, cancelled ones included. */
  readonly todayBookings = collectionSignal<Booking>(() => this.dayBookingsQuery(this.today()));

  /** Whether today's bookings couldn't be read, so no room's status is known. */
  readonly bookingsUnavailable = computed(() => !!this.todayBookings.error());

  /** Listens to today's bookings again, after they couldn't be read. */
  retryBookings(): void {
    this.todayBookings.retry();
  }

  /**
   * Each room's status now: free, busy or waiting for check-in. Empty until
   * today's bookings have loaded, so a busy room never shows as free meanwhile,
   * and unavailable if they couldn't be read.
   */
  readonly roomStatuses = computed<Map<string, RoomStatus>>(() => {
    const roomIds = (this.rooms() ?? []).map((room) => room.id);
    if (this.bookingsUnavailable()) return new Map(roomIds.map((id) => [id, STATUS_UNAVAILABLE]));
    const bookings = this.todayBookings();
    if (!bookings) return new Map();
    return roomStatuses(roomIds, bookings, this.now(), this.formatTime());
  });

  private readonly profiles = resource({
    params: () => {
      const memberIds = this.office()?.memberIds;
      return memberIds?.length ? { memberIds } : undefined;
    },
    loader: ({ params }) => this.userService.getUsersByIds(params.memberIds),
  });

  /** Everyone in the office: owner first, then admins, room managers and members, by name. */
  readonly members = computed<OfficeMember[]>(() => {
    const office = this.office();
    if (!office) return [];
    // A failed profile read leaves the resource in its error state, where
    // value() throws; fall back to the placeholder names instead.
    const users = this.profiles.hasValue() ? this.profiles.value() : [];
    return office.memberIds
      .map((id): OfficeMember => {
        const user = users.find((candidate) => candidate.id === id);
        return {
          id,
          name: user?.displayName || user?.email || 'Unknown user',
          email: user?.email ?? '',
          photoURL: user?.photoURL ?? null,
          role: officeRoleOf(office, id) as OfficeRole,
        };
      })
      .sort((a, b) => ROLE_RANK[a.role] - ROLE_RANK[b.role] || a.name.localeCompare(b.name));
  });

  /** The people someone can ask to a meeting: everyone in the office but themselves. */
  readonly attendeeOptions = computed<AttendeeChoice[]>(() => {
    const me = this.currentUserId();
    return this.members()
      .filter((member) => member.id !== me)
      .map(({ id, name, email, photoURL }) => ({ uid: id, name, email: email || null, photoURL }));
  });

  updateOffice(updates: UpdateOfficeInput): Promise<void> {
    return this.officeService.updateOffice(this.requireOfficeId(), updates);
  }

  deleteOffice(): Promise<void> {
    return this.officeService.deleteOffice(this.requireOfficeId());
  }

  /** Adds the Board user with this email and resolves with a message to show. */
  async inviteByEmail(email: string): Promise<string> {
    const officeId = this.requireOfficeId();
    // Read before the lookup: by the time it returns, the route may show another office.
    const memberIds = this.office()?.memberIds ?? [];
    const userId = await this.userService.findUserIdByEmail(email);
    if (!userId) throw new Error(`No Board user found with email: ${email}`);
    if (memberIds.includes(userId)) return `${email} is already in this office`;
    await this.officeService.addMember(officeId, userId);
    return `Added ${email} to the office`;
  }

  removeMember(userId: string): Promise<void> {
    return this.officeService.removeMember(this.requireOfficeId(), userId);
  }

  setRole(userId: string, role: Exclude<OfficeRole, 'owner'>): Promise<void> {
    return this.officeService.setRole(this.requireOfficeId(), userId, role);
  }

  /** Saves an edit to the office's own facilities, taking any removed off the rooms that had them. */
  updateFacilities(changes: OfficeFacilityChanges): Promise<void> {
    const officeId = this.requireOfficeId();
    const roomIds = (this.rooms() ?? [])
      .filter((room) => room.customFacilities?.some((id) => changes.removed.includes(id)))
      .map((room) => room.id);
    return this.officeService.updateFacilities(officeId, changes, roomIds);
  }

  leaveOffice(): Promise<void> {
    const userId = this.currentUserId();
    if (!userId) return Promise.reject(new Error('Not authenticated'));
    return this.officeService.removeMember(this.requireOfficeId(), userId);
  }

  async createRoom(input: RoomSettingsInput): Promise<void> {
    const officeId = this.requireOfficeId();
    await this.officeService.createRoom(officeId, input, getOrderAtEnd(this.rooms() ?? []));
  }

  updateRoom(roomId: string, updates: UpdateRoomInput): Promise<void> {
    return this.officeService.updateRoom(this.requireOfficeId(), roomId, updates);
  }

  deleteRoom(roomId: string): Promise<void> {
    return this.officeService.deleteRoom(this.requireOfficeId(), roomId);
  }

  /** Books `roomId` and resolves with the booking's id. Times are epoch milliseconds. */
  bookRoom(roomId: string, booking: NewBooking): Promise<string> {
    const officeId = this.requireOfficeId();
    return this.bookingService.send({ action: 'create', officeId, roomId, ...booking });
  }

  cancelBooking(bookingId: string): Promise<string> {
    return this.bookingService.send({
      action: 'cancel',
      officeId: this.requireOfficeId(),
      bookingId,
    });
  }

  endBooking(bookingId: string): Promise<string> {
    return this.bookingService.send({ action: 'end', officeId: this.requireOfficeId(), bookingId });
  }

  extendBooking(bookingId: string, end: number): Promise<string> {
    const officeId = this.requireOfficeId();
    return this.bookingService.send({ action: 'extend', officeId, bookingId, end });
  }

  /**
   * Moves or resizes a booking, and changes its title, description or
   * attendees when given them. Times are epoch milliseconds.
   */
  updateBooking(bookingId: string, change: BookingChange): Promise<string> {
    const officeId = this.requireOfficeId();
    return this.bookingService.send({ action: 'update', officeId, bookingId, ...change });
  }

  checkIn(bookingId: string): Promise<string> {
    return this.bookingService.send({
      action: 'checkIn',
      officeId: this.requireOfficeId(),
      bookingId,
    });
  }

  /** Sets the Board tasks a meeting is about, or clears them with null. */
  setAgenda(bookingId: string, agenda: AgendaInput | null): Promise<string> {
    const officeId = this.requireOfficeId();
    return this.bookingService.send({ action: 'setAgenda', officeId, bookingId, agenda });
  }

  /** Adds a meeting's action items to a board as new tasks. */
  captureActionItems(bookingId: string, items: ActionItemsInput): Promise<string> {
    const officeId = this.requireOfficeId();
    return this.bookingService.send({
      action: 'captureActionItems',
      officeId,
      bookingId,
      ...items,
    });
  }

  private requireOfficeId(): string {
    const officeId = this.officeId();
    if (!officeId) throw new Error('No office selected');
    return officeId;
  }
}
