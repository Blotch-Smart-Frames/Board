import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { collection, doc, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import { AuthStore } from '../../../core/auth/auth.store';
import { OfficeService } from '../../../core/services/office.service';
import { RoomsBookingService } from '../../../core/services/rooms-booking.service';
import { UserService } from '../../../core/services/user.service';
import {
  DEFAULT_ROOM_CHECK_IN,
  DEFAULT_ROOM_PRIVACY,
  DEFAULT_ROOM_WALK_UP,
} from '../../../shared/types/board';
import { CLOCK_TICK_MS, OfficeStore } from './office.store';

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  query: vi.fn((ref: { path: string }, ...constraints: unknown[]) => ({ ref, constraints })),
  orderBy: vi.fn((field: string) => ({ orderBy: field })),
  where: vi.fn((field: string, op: string, value: unknown) => ({ where: [field, op, value] })),
  Timestamp: { fromMillis: (millis: number) => ({ millis, toMillis: () => millis }) },
  onSnapshot: vi.fn(),
}));

const HOUR = 3_600_000;
/** 10:00 in London on 13 October 2026. */
const NOW = Date.UTC(2026, 9, 13, 9, 0);

type SnapshotCallback = (snapshot: unknown) => void;

const office = {
  name: 'HQ',
  ownerId: 'owner',
  memberIds: ['owner', 'admin', 'member', 'zed', 'ghost'],
  adminIds: ['admin'],
  timeZone: 'Europe/London',
};

function docSnapshot(id: string, data: Record<string, unknown> | undefined) {
  return { exists: () => data !== undefined, id, data: () => data };
}

function collectionSnapshot(docs: { id: string; order: string; [field: string]: unknown }[]) {
  return { docs: docs.map(({ id, ...data }) => ({ id, data: () => data })) };
}

function makeOfficeService() {
  return {
    updateOffice: vi.fn().mockResolvedValue(undefined),
    deleteOffice: vi.fn().mockResolvedValue(undefined),
    addMember: vi.fn().mockResolvedValue(undefined),
    removeMember: vi.fn().mockResolvedValue(undefined),
    setRole: vi.fn().mockResolvedValue(undefined),
    updateFacilities: vi.fn().mockResolvedValue(undefined),
    createRoom: vi.fn().mockResolvedValue('room-new'),
    updateRoom: vi.fn().mockResolvedValue(undefined),
    deleteRoom: vi.fn().mockResolvedValue(undefined),
  };
}

describe('OfficeStore', () => {
  let paramMap$: BehaviorSubject<ReturnType<typeof convertToParamMap>>;
  let user: ReturnType<typeof signal<{ uid: string } | null>>;
  let callbacks: Map<string, SnapshotCallback>;
  let officeService: ReturnType<typeof makeOfficeService>;
  let userService: {
    getUsersByIds: ReturnType<typeof vi.fn>;
    findUserIdByEmail: ReturnType<typeof vi.fn>;
  };
  let bookingService: { send: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    paramMap$ = new BehaviorSubject(convertToParamMap({ officeId: 'hq' }));
    user = signal({ uid: 'owner' });
    callbacks = new Map();
    officeService = makeOfficeService();
    userService = {
      getUsersByIds: vi.fn().mockResolvedValue([
        { id: 'owner', displayName: 'Olive', email: 'olive@example.com', photoURL: 'olive.png' },
        { id: 'admin', displayName: 'Ada', email: 'ada@example.com' },
        { id: 'member', displayName: 'Bea', email: 'bea@example.com' },
        { id: 'zed', displayName: '', email: 'zed@example.com' },
      ]),
      findUserIdByEmail: vi.fn(),
    };
    bookingService = { send: vi.fn().mockResolvedValue('b1') };
    vi.mocked(onSnapshot).mockImplementation((ref: unknown, next: unknown) => {
      const target = ref as { path?: string; ref?: { path: string } };
      callbacks.set(target.path ?? target.ref!.path, next as SnapshotCallback);
      return vi.fn();
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: FIRESTORE_DB, useValue: {} },
        { provide: ActivatedRoute, useValue: { paramMap: paramMap$ } },
        { provide: AuthStore, useValue: { user } },
        { provide: OfficeService, useValue: officeService },
        { provide: UserService, useValue: userService },
        { provide: RoomsBookingService, useValue: bookingService },
        OfficeStore,
      ],
    });
  });

  function setUp() {
    const store = TestBed.inject(OfficeStore);
    TestBed.flushEffects();
    return store;
  }

  function emitOffice(data: Record<string, unknown> | undefined = office) {
    callbacks.get('offices/hq')!(docSnapshot('hq', data));
  }

  it('subscribes to the office and its rooms in order', () => {
    const store = setUp();

    expect(store.officeId()).toBe('hq');
    expect(doc).toHaveBeenCalledWith({}, 'offices', 'hq');
    expect(collection).toHaveBeenCalledWith({}, 'offices', 'hq', 'rooms');
    expect(orderBy).toHaveBeenCalledWith('order');
    expect(query).toHaveBeenCalled();

    callbacks.get('offices/hq/rooms')!(collectionSnapshot([{ id: 'r1', order: 'a0' }]));
    expect(store.rooms()).toEqual([{ id: 'r1', order: 'a0' }]);
  });

  it('subscribes to nothing without an office id', () => {
    paramMap$.next(convertToParamMap({}));
    const store = setUp();

    expect(store.office()).toBeNull();
    expect(store.rooms()).toEqual([]);
    expect(store.members()).toEqual([]);
    expect(onSnapshot).not.toHaveBeenCalled();
  });

  it("works out the signed-in user's role", () => {
    const store = setUp();
    expect(store.role()).toBeNull();
    expect(store.canManage()).toBe(false);

    emitOffice();
    expect(store.role()).toBe('owner');
    expect(store.canManage()).toBe(true);

    user.set({ uid: 'admin' });
    expect(store.role()).toBe('admin');
    expect(store.canManage()).toBe(true);

    user.set({ uid: 'member' });
    expect(store.role()).toBe('member');
    expect(store.canManage()).toBe(false);
    expect(store.canManageRooms()).toBe(false);

    user.set(null);
    expect(store.role()).toBeNull();
  });

  it('lets room managers set up rooms without running the office', () => {
    const store = setUp();
    emitOffice({ ...office, roomManagerIds: ['zed'] });
    expect(store.canManageRooms()).toBe(true);

    user.set({ uid: 'zed' });
    expect(store.role()).toBe('roomManager');
    expect(store.canManage()).toBe(false);
    expect(store.canManageRooms()).toBe(true);

    user.set({ uid: 'admin' });
    expect(store.canManageRooms()).toBe(true);
  });

  it("offers the built-in facilities, then the office's own", () => {
    const store = setUp();
    expect(store.facilities()).toEqual({});
    expect(store.facilityOptions()).toHaveLength(9);

    emitOffice({ ...office, facilities: { 'f-zoom': 'Zoom Room' } });
    expect(store.facilities()).toEqual({ 'f-zoom': 'Zoom Room' });
    expect(store.facilityOptions().at(-1)).toEqual({ key: 'f-zoom', label: 'Zoom Room' });
  });

  it('leaves out a facility stored without a name, so nothing that lists them breaks', () => {
    const store = setUp();
    emitOffice({ ...office, facilities: { 'f-zoom': 'Zoom Room', 'f-bad': 7 } });
    expect(store.facilities()).toEqual({ 'f-zoom': 'Zoom Room' });
    expect(store.facilityOptions().slice(9)).toEqual([{ key: 'f-zoom', label: 'Zoom Room' }]);
  });

  it('lists members by role, then name, with profile fallbacks', async () => {
    const store = setUp();
    emitOffice();
    await TestBed.inject(ApplicationRef).whenStable();

    expect(userService.getUsersByIds).toHaveBeenCalledWith(office.memberIds);
    expect(store.members()).toEqual([
      {
        id: 'owner',
        name: 'Olive',
        email: 'olive@example.com',
        photoURL: 'olive.png',
        role: 'owner',
      },
      { id: 'admin', name: 'Ada', email: 'ada@example.com', photoURL: null, role: 'admin' },
      { id: 'member', name: 'Bea', email: 'bea@example.com', photoURL: null, role: 'member' },
      { id: 'ghost', name: 'Unknown user', email: '', photoURL: null, role: 'member' },
      {
        id: 'zed',
        name: 'zed@example.com',
        email: 'zed@example.com',
        photoURL: null,
        role: 'member',
      },
    ]);
  });

  it('offers everyone else in the office as attendees', async () => {
    const store = setUp();
    emitOffice();
    await TestBed.inject(ApplicationRef).whenStable();

    expect(store.attendeeOptions()).toEqual([
      { uid: 'admin', name: 'Ada', email: 'ada@example.com', photoURL: null },
      { uid: 'member', name: 'Bea', email: 'bea@example.com', photoURL: null },
      // No profile, so no address to show.
      { uid: 'ghost', name: 'Unknown user', email: null, photoURL: null },
      { uid: 'zed', name: 'zed@example.com', email: 'zed@example.com', photoURL: null },
    ]);
  });

  it('lists room managers after admins', async () => {
    const store = setUp();
    emitOffice({
      ...office,
      memberIds: ['owner', 'admin', 'member', 'zed'],
      roomManagerIds: ['zed'],
    });
    await TestBed.inject(ApplicationRef).whenStable();

    expect(store.members().map(({ id, role }) => [id, role])).toEqual([
      ['owner', 'owner'],
      ['admin', 'admin'],
      ['zed', 'roomManager'],
      ['member', 'member'],
    ]);
  });

  it("still lists members when their profiles can't be read", async () => {
    userService.getUsersByIds.mockRejectedValue(new Error('offline'));
    const store = setUp();
    emitOffice({ ...office, memberIds: ['owner'] });
    await TestBed.inject(ApplicationRef).whenStable();

    expect(store.members()).toEqual([
      { id: 'owner', name: 'Unknown user', email: '', photoURL: null, role: 'owner' },
    ]);
  });

  it('shows members before their profiles load', () => {
    const store = setUp();
    emitOffice({ ...office, memberIds: ['owner'] });

    expect(store.members()).toEqual([
      { id: 'owner', name: 'Unknown user', email: '', photoURL: null, role: 'owner' },
    ]);
  });

  it('updates and deletes the office', async () => {
    const store = setUp();

    await store.updateOffice({ name: 'Head office' });
    await store.deleteOffice();

    expect(officeService.updateOffice).toHaveBeenCalledWith('hq', { name: 'Head office' });
    expect(officeService.deleteOffice).toHaveBeenCalledWith('hq');
  });

  it('invites a Board user by email', async () => {
    const store = setUp();
    emitOffice();
    userService.findUserIdByEmail.mockResolvedValue('new');

    await expect(store.inviteByEmail('new@example.com')).resolves.toBe(
      'Added new@example.com to the office',
    );
    expect(officeService.addMember).toHaveBeenCalledWith('hq', 'new');
  });

  it('says so when the invited person is already a member', async () => {
    const store = setUp();
    emitOffice();
    userService.findUserIdByEmail.mockResolvedValue('member');

    await expect(store.inviteByEmail('bea@example.com')).resolves.toBe(
      'bea@example.com is already in this office',
    );
    expect(officeService.addMember).not.toHaveBeenCalled();
  });

  it('checks the office the invite started in, even if you switch offices meanwhile', async () => {
    const store = setUp();
    emitOffice();
    let resolveLookup!: (userId: string) => void;
    userService.findUserIdByEmail.mockReturnValue(
      new Promise((resolve) => (resolveLookup = resolve)),
    );

    const invite = store.inviteByEmail('new@example.com');
    paramMap$.next(convertToParamMap({ officeId: 'other' }));
    TestBed.flushEffects();
    callbacks.get('offices/other')!(
      docSnapshot('other', { ...office, memberIds: ['owner', 'new'] }),
    );
    resolveLookup('new');

    await expect(invite).resolves.toBe('Added new@example.com to the office');
    expect(officeService.addMember).toHaveBeenCalledWith('hq', 'new');
  });

  it('adds the person even if the office has not loaded yet', async () => {
    const store = setUp();
    userService.findUserIdByEmail.mockResolvedValue('new');

    await store.inviteByEmail('new@example.com');

    expect(officeService.addMember).toHaveBeenCalledWith('hq', 'new');
  });

  it('rejects an email with no Board account', async () => {
    const store = setUp();
    userService.findUserIdByEmail.mockResolvedValue(null);

    await expect(store.inviteByEmail('nobody@example.com')).rejects.toThrow(
      'No Board user found with email: nobody@example.com',
    );
  });

  it('removes members, changes roles and leaves', async () => {
    const store = setUp();

    await store.removeMember('member');
    await store.setRole('member', 'roomManager');
    user.set({ uid: 'admin' });
    await store.leaveOffice();

    expect(officeService.removeMember).toHaveBeenCalledWith('hq', 'member');
    expect(officeService.setRole).toHaveBeenCalledWith('hq', 'member', 'roomManager');
    expect(officeService.removeMember).toHaveBeenCalledWith('hq', 'admin');
  });

  it("saves the office's facilities, taking removed ones off the rooms that had them", async () => {
    const store = setUp();
    emitOffice({ ...office, facilities: { 'f-zoom': 'Zoom Room', 'f-tv': 'Big TV' } });
    callbacks.get('offices/hq/rooms')!(
      collectionSnapshot([
        { id: 'r1', order: 'a0', customFacilities: ['f-zoom'] },
        { id: 'r2', order: 'a1', customFacilities: ['f-tv'] },
        { id: 'r3', order: 'a2' },
      ]),
    );

    const changes = { set: { 'f-tv': 'Large TV', 'f-new': 'Coffee machine' }, removed: ['f-zoom'] };
    await store.updateFacilities(changes);

    expect(officeService.updateFacilities).toHaveBeenCalledWith('hq', changes, ['r1']);
  });

  it('saves facilities before the rooms have loaded', async () => {
    const store = setUp();
    emitOffice();

    const changes = { set: { 'f-new': 'Coffee machine' }, removed: [] };
    await store.updateFacilities(changes);

    expect(officeService.updateFacilities).toHaveBeenCalledWith('hq', changes, []);
  });

  it('refuses to leave when signed out', async () => {
    user.set(null);
    const store = setUp();

    await expect(store.leaveOffice()).rejects.toThrow('Not authenticated');
  });

  it('adds rooms at the end of the list', async () => {
    const store = setUp();
    const input = {
      name: 'Focus',
      capacity: 2,
      floor: null,
      amenities: [],
      customFacilities: [],
      privacy: DEFAULT_ROOM_PRIVACY,
      checkIn: DEFAULT_ROOM_CHECK_IN,
      walkUp: DEFAULT_ROOM_WALK_UP,
    };

    await store.createRoom(input);
    expect(officeService.createRoom).toHaveBeenLastCalledWith('hq', input, 'a0');

    callbacks.get('offices/hq/rooms')!(collectionSnapshot([{ id: 'r1', order: 'a0' }]));
    await store.createRoom(input);
    expect(officeService.createRoom).toHaveBeenLastCalledWith('hq', input, 'a1');
  });

  it('updates and deletes rooms', async () => {
    const store = setUp();

    await store.updateRoom('r1', { capacity: 4 });
    await store.deleteRoom('r1');

    expect(officeService.updateRoom).toHaveBeenCalledWith('hq', 'r1', { capacity: 4 });
    expect(officeService.deleteRoom).toHaveBeenCalledWith('hq', 'r1');
  });

  it('refuses office actions with no office selected', () => {
    paramMap$.next(convertToParamMap({}));
    const store = setUp();

    expect(() => store.deleteRoom('r1')).toThrow('No office selected');
  });

  describe('bookings', () => {
    const ts = (millis: number) => ({ toMillis: () => millis });

    function emitBookings(path: string, bookings: Record<string, unknown>[]) {
      callbacks.get(path)!({
        docs: bookings.map(({ id, ...data }) => ({ id, data: () => data })),
      });
    }

    function booking(id: string, roomId: string, start: number, end: number, status = 'confirmed') {
      return {
        id,
        roomId,
        status,
        start: ts(start),
        end: ts(end),
        checkInDeadline: null,
        checkedInAt: null,
      };
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(NOW);
    });
    afterEach(() => vi.useRealTimers());

    it("listens to today's bookings in the office's time zone once it loads", () => {
      const store = setUp();
      expect(callbacks.has('offices/hq/bookings')).toBe(false);
      expect(store.dayBookingsQuery('2026-10-13')).toBeNull();

      emitOffice();
      TestBed.flushEffects();

      expect(store.timeZone()).toBe('Europe/London');
      expect(store.today()).toBe('2026-10-13');
      // London is on summer time, so the day starts at 23:00 UTC the day before.
      const dayStart = Date.UTC(2026, 9, 12, 23);
      expect(where).toHaveBeenCalledWith(
        'start',
        '>=',
        expect.objectContaining({ millis: dayStart - 12 * HOUR }),
      );
      expect(where).toHaveBeenCalledWith(
        'start',
        '<',
        expect.objectContaining({ millis: dayStart + 24 * HOUR }),
      );
      expect(orderBy).toHaveBeenCalledWith('start');
      expect(callbacks.has('offices/hq/bookings')).toBe(true);
    });

    it('can narrow a day to one room', () => {
      const store = setUp();
      emitOffice();

      const narrowed = store.dayBookingsQuery('2026-10-14', 'r1') as unknown as {
        constraints: unknown[];
      };
      expect(narrowed.constraints[0]).toEqual({ where: ['roomId', '==', 'r1'] });
    });

    it('can cover a week, ending with its last day', () => {
      const store = setUp();
      emitOffice();
      vi.mocked(where).mockClear();

      store.bookingsQuery('2026-10-12', 7, 'r1');
      // The 18th is still on summer time; the clocks go back on the 25th.
      expect(where).toHaveBeenCalledWith(
        'start',
        '<',
        expect.objectContaining({ millis: Date.UTC(2026, 9, 18, 23) }),
      );
    });

    it('has no statuses before anything loads', () => {
      const store = TestBed.inject(OfficeStore);
      expect(store.roomStatuses().size).toBe(0);
    });

    it("uses the browser's time zone until the office loads", () => {
      const store = setUp();
      expect(store.timeZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    });

    it('has no statuses while the rooms are still loading', () => {
      const store = setUp();
      emitOffice();
      TestBed.flushEffects();
      emitBookings('offices/hq/bookings', []);
      expect(store.roomStatuses().size).toBe(0);
    });

    it("works out each room's status and keeps it current", () => {
      const store = setUp();
      emitOffice();
      TestBed.flushEffects();
      callbacks.get('offices/hq/rooms')!(
        collectionSnapshot([
          { id: 'r1', order: 'a0' },
          { id: 'r2', order: 'a1' },
        ]),
      );
      // Rooms can arrive before the bookings: no room looks free until they're known.
      expect(store.roomStatuses().get('r1')).toBeUndefined();

      emitBookings('offices/hq/bookings', []);
      expect(store.roomStatuses().get('r1')).toEqual({
        tone: 'free',
        label: 'Free for the rest of today',
      });

      emitBookings('offices/hq/bookings', [
        booking('b1', 'r1', NOW - HOUR, NOW + 30 * 60_000),
        booking('b2', 'r2', NOW + 60_000, NOW + HOUR),
        booking('b3', 'r2', NOW - HOUR, NOW + HOUR, 'cancelled'),
      ]);
      expect(Object.fromEntries(store.roomStatuses())).toEqual({
        r1: { tone: 'busy', label: 'Busy until 10:30 AM' },
        r2: { tone: 'free', label: 'Free until 10:01 AM' },
      });

      vi.advanceTimersByTime(CLOCK_TICK_MS * 2);
      expect(store.now()).toBe(NOW + CLOCK_TICK_MS * 2);
      expect(store.roomStatuses().get('r2')).toEqual({
        tone: 'busy',
        label: 'Busy until 11:00 AM',
      });
    });

    it("shows every room's status as unavailable when today's bookings can't be read, until a retry works", () => {
      const failures = new Map<string, (error: unknown) => void>();
      vi.mocked(onSnapshot).mockImplementation((ref: unknown, next: unknown, fail?: unknown) => {
        const target = ref as { path?: string; ref?: { path: string } };
        const path = target.path ?? target.ref!.path;
        callbacks.set(path, next as SnapshotCallback);
        failures.set(path, fail as (error: unknown) => void);
        return vi.fn();
      });
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      const store = setUp();
      emitOffice();
      TestBed.flushEffects();
      callbacks.get('offices/hq/rooms')!(collectionSnapshot([{ id: 'r1', order: 'a0' }]));

      failures.get('offices/hq/bookings')!(new Error('permission-denied'));
      TestBed.flushEffects();

      // Not "Free": nothing is known about the room.
      expect(store.roomStatuses().get('r1')).toEqual({
        tone: 'unknown',
        label: 'Status unavailable',
      });
      expect(store.bookingsUnavailable()).toBe(true);

      const listens = vi.mocked(onSnapshot).mock.calls.length;
      store.retryBookings();
      TestBed.flushEffects();

      expect(vi.mocked(onSnapshot).mock.calls.length).toBe(listens + 1);
      expect(store.bookingsUnavailable()).toBe(false);
      expect(store.roomStatuses().get('r1')).toBeUndefined();
      emitBookings('offices/hq/bookings', []);
      expect(store.roomStatuses().get('r1')?.tone).toBe('free');
      logged.mockRestore();
    });

    it('sends booking changes to the server', async () => {
      const store = setUp();

      await expect(
        store.bookRoom('r1', {
          title: 'Standup',
          start: NOW,
          end: NOW + HOUR,
          description: 'Notes',
          attendees: [{ uid: 'admin' }, { email: 'guest@example.com' }],
        }),
      ).resolves.toBe('b1');
      await store.cancelBooking('b1');
      await store.endBooking('b1');
      await store.extendBooking('b1', NOW + 2 * HOUR);
      await store.updateBooking('b1', { start: NOW + HOUR, end: NOW + 2 * HOUR, title: 'Retro' });
      await store.checkIn('b1');
      await store.setAgenda('b1', { boardId: 'board1', taskIds: ['t1'], showOnDisplay: true });
      await store.captureActionItems('b1', { boardId: null, list: 'l1', titles: ['Ship it'] });

      expect(bookingService.send.mock.calls.map(([request]) => request)).toEqual([
        {
          action: 'create',
          officeId: 'hq',
          roomId: 'r1',
          title: 'Standup',
          start: NOW,
          end: NOW + HOUR,
          description: 'Notes',
          attendees: [{ uid: 'admin' }, { email: 'guest@example.com' }],
        },
        { action: 'cancel', officeId: 'hq', bookingId: 'b1' },
        { action: 'end', officeId: 'hq', bookingId: 'b1' },
        { action: 'extend', officeId: 'hq', bookingId: 'b1', end: NOW + 2 * HOUR },
        {
          action: 'update',
          officeId: 'hq',
          bookingId: 'b1',
          start: NOW + HOUR,
          end: NOW + 2 * HOUR,
          title: 'Retro',
        },
        { action: 'checkIn', officeId: 'hq', bookingId: 'b1' },
        {
          action: 'setAgenda',
          officeId: 'hq',
          bookingId: 'b1',
          agenda: { boardId: 'board1', taskIds: ['t1'], showOnDisplay: true },
        },
        {
          action: 'captureActionItems',
          officeId: 'hq',
          bookingId: 'b1',
          boardId: null,
          list: 'l1',
          titles: ['Ship it'],
        },
      ]);
    });

    it('reads the open room from the route', () => {
      paramMap$.next(convertToParamMap({ officeId: 'hq', roomId: 'r1' }));
      const store = setUp();
      expect(store.roomId()).toBe('r1');
    });
  });
});
