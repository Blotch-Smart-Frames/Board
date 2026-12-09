import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { collection, doc, onSnapshot, orderBy, query } from 'firebase/firestore';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import { AuthStore } from '../../../core/auth/auth.store';
import { OfficeService } from '../../../core/services/office.service';
import { UserService } from '../../../core/services/user.service';
import { OfficeStore } from './office.store';

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  query: vi.fn((ref: { path: string }, ...constraints: unknown[]) => ({ ref, constraints })),
  orderBy: vi.fn((field: string) => ({ orderBy: field })),
  onSnapshot: vi.fn(),
}));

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

function collectionSnapshot(docs: { id: string; order: string }[]) {
  return { docs: docs.map(({ id, ...data }) => ({ id, data: () => data })) };
}

function makeOfficeService() {
  return {
    updateOffice: vi.fn().mockResolvedValue(undefined),
    deleteOffice: vi.fn().mockResolvedValue(undefined),
    addMember: vi.fn().mockResolvedValue(undefined),
    removeMember: vi.fn().mockResolvedValue(undefined),
    setAdmin: vi.fn().mockResolvedValue(undefined),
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
    getUserByEmail: ReturnType<typeof vi.fn>;
  };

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
      getUserByEmail: vi.fn(),
    };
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

    user.set(null);
    expect(store.role()).toBeNull();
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
    userService.getUserByEmail.mockResolvedValue({ id: 'new' });

    await expect(store.inviteByEmail('new@example.com')).resolves.toBe(
      'Added new@example.com to the office',
    );
    expect(officeService.addMember).toHaveBeenCalledWith('hq', 'new');
  });

  it('says so when the invited person is already a member', async () => {
    const store = setUp();
    emitOffice();
    userService.getUserByEmail.mockResolvedValue({ id: 'member' });

    await expect(store.inviteByEmail('bea@example.com')).resolves.toBe(
      'bea@example.com is already in this office',
    );
    expect(officeService.addMember).not.toHaveBeenCalled();
  });

  it('checks the office the invite started in, even if you switch offices meanwhile', async () => {
    const store = setUp();
    emitOffice();
    let resolveLookup!: (user: { id: string }) => void;
    userService.getUserByEmail.mockReturnValue(new Promise((resolve) => (resolveLookup = resolve)));

    const invite = store.inviteByEmail('new@example.com');
    paramMap$.next(convertToParamMap({ officeId: 'other' }));
    TestBed.flushEffects();
    callbacks.get('offices/other')!(
      docSnapshot('other', { ...office, memberIds: ['owner', 'new'] }),
    );
    resolveLookup({ id: 'new' });

    await expect(invite).resolves.toBe('Added new@example.com to the office');
    expect(officeService.addMember).toHaveBeenCalledWith('hq', 'new');
  });

  it('adds the person even if the office has not loaded yet', async () => {
    const store = setUp();
    userService.getUserByEmail.mockResolvedValue({ id: 'new' });

    await store.inviteByEmail('new@example.com');

    expect(officeService.addMember).toHaveBeenCalledWith('hq', 'new');
  });

  it('rejects an email with no Board account', async () => {
    const store = setUp();
    userService.getUserByEmail.mockResolvedValue(null);

    await expect(store.inviteByEmail('nobody@example.com')).rejects.toThrow(
      'No Board user found with email: nobody@example.com',
    );
  });

  it('removes members, changes admins and leaves', async () => {
    const store = setUp();

    await store.removeMember('member');
    await store.setAdmin('member', true);
    user.set({ uid: 'admin' });
    await store.leaveOffice();

    expect(officeService.removeMember).toHaveBeenCalledWith('hq', 'member');
    expect(officeService.setAdmin).toHaveBeenCalledWith('hq', 'member', true);
    expect(officeService.removeMember).toHaveBeenCalledWith('hq', 'admin');
  });

  it('refuses to leave when signed out', async () => {
    user.set(null);
    const store = setUp();

    await expect(store.leaveOffice()).rejects.toThrow('Not authenticated');
  });

  it('adds rooms at the end of the list', async () => {
    const store = setUp();
    const input = { name: 'Focus', capacity: 2, floor: null, amenities: [] };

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
});
