import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { onSnapshot } from 'firebase/firestore';
import { FIRESTORE_DB } from '../firebase/firebase.config';
import { AuthStore } from '../auth/auth.store';
import { OrganizationService } from '../services/organization.service';
import { UserService } from '../services/user.service';
import { CURRENT_ORG_KEY, OrganizationStore } from './organization.store';

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  collectionGroup: vi.fn((_db: unknown, id: string) => ({ path: `group:${id}` })),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  query: vi.fn((ref: { path: string }, ...constraints: unknown[]) => ({
    path: ref.path,
    constraints,
  })),
  where: vi.fn((field: string, op: string, value: unknown) => ({ field, op, value })),
  onSnapshot: vi.fn(),
}));

type Listener = { next: (snapshot: unknown) => void; fail: (error: unknown) => void };

type FakeUser = {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
};

const ada: FakeUser = {
  uid: 'ada',
  email: 'ada@example.com',
  emailVerified: true,
  displayName: 'Ada Lovelace',
};

const membershipDoc = (orgId: string, role: string) => ({
  id: 'ada',
  ref: { parent: { parent: { id: orgId } } },
  data: () => ({ uid: 'ada', role }),
});

const plainDoc = (id: string, data: Record<string, unknown>) => ({ id, data: () => data });

const orgSnapshot = (id: string, data: Record<string, unknown> | null) => ({
  id,
  exists: () => data !== null,
  data: () => data,
});

const org = (name: string, ownerId = 'someone-else') => ({ name, color: '#6366f1', ownerId });

describe('OrganizationStore', () => {
  let listeners: Map<string, Listener>;
  let user: ReturnType<typeof signal<FakeUser | null | undefined>>;
  let organizationService: {
    invitesFor: ReturnType<typeof vi.fn>;
    acceptInvite: ReturnType<typeof vi.fn>;
    membershipIds: ReturnType<typeof vi.fn>;
    createOrganization: ReturnType<typeof vi.fn>;
  };
  let userService: { getUsersByIds: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    listeners = new Map();
    user = signal<FakeUser | null | undefined>(null);
    organizationService = {
      invitesFor: vi.fn().mockResolvedValue([]),
      acceptInvite: vi.fn().mockResolvedValue(undefined),
      membershipIds: vi.fn().mockResolvedValue(['existing']),
      createOrganization: vi.fn().mockResolvedValue('new-org'),
    };
    userService = { getUsersByIds: vi.fn().mockResolvedValue([]) };

    vi.mocked(onSnapshot).mockImplementation(((
      ref: { path: string },
      next: (snapshot: unknown) => void,
      fail: (error: unknown) => void,
    ) => {
      listeners.set(ref.path, { next, fail });
      return vi.fn();
    }) as never);

    TestBed.configureTestingModule({
      providers: [
        { provide: FIRESTORE_DB, useValue: {} },
        { provide: AuthStore, useValue: { user } },
        { provide: OrganizationService, useValue: organizationService },
        { provide: UserService, useValue: userService },
      ],
    });
  });

  async function settle() {
    TestBed.flushEffects();
    await TestBed.inject(ApplicationRef).whenStable();
    TestBed.flushEffects();
  }

  function emit(path: string, snapshot: unknown) {
    const listener = listeners.get(path);
    if (!listener) throw new Error(`Nothing listens to ${path}`);
    listener.next(snapshot);
  }

  /** Signs Ada in to `memberships`, with each organization's document as given. */
  async function signedIn(
    memberships: [orgId: string, role: string][],
    orgs: Record<string, Record<string, unknown> | null> = {},
  ) {
    const store = TestBed.inject(OrganizationStore);
    user.set(ada);
    await settle();
    emit('group:members', {
      docs: memberships.map(([orgId, role]) => membershipDoc(orgId, role)),
    });
    await settle();
    for (const [id, data] of Object.entries(orgs)) {
      emit(`organizations/${id}`, orgSnapshot(id, data));
    }
    await settle();
    return store;
  }

  describe('signed out', () => {
    it('belongs to nothing and has no current organization', async () => {
      const store = TestBed.inject(OrganizationStore);
      await settle();

      expect(store.organizations()).toEqual([]);
      expect(store.currentOrgId()).toBeNull();
      expect(store.currentOrg()).toBeNull();
      expect(store.isReady()).toBe(false);
      expect(store.role()).toBeNull();
      expect(store.isOwner()).toBe(false);
      expect(store.can('boards.create')).toBe(false);
      expect(store.members()).toEqual([]);
      expect(store.membersLoaded()).toBe(true);
      expect(organizationService.invitesFor).not.toHaveBeenCalled();
    });
  });

  describe('loading', () => {
    it('has no organizations until the memberships and every organization have loaded', async () => {
      const store = TestBed.inject(OrganizationStore);
      user.set(ada);
      await settle();
      expect(store.organizations()).toBeUndefined();

      emit('group:members', {
        docs: [membershipDoc('o1', 'member'), membershipDoc('o2', 'admin')],
      });
      await settle();
      expect(store.organizations()).toBeUndefined();

      emit('organizations/o1', orgSnapshot('o1', org('Beta')));
      await settle();
      expect(store.organizations()).toBeUndefined();

      expect(store.canSwitch()).toBe(false);
      expect(store.members()).toEqual([]);
      expect(store.memberIds().size).toBe(0);

      emit('organizations/o2', orgSnapshot('o2', org('Alpha')));
      await settle();
      expect(store.organizations()?.map((o) => o.name)).toEqual(['Alpha', 'Beta']);
      expect(store.membersLoaded()).toBe(false);
    });

    it('leaves out organizations that are gone or can no longer be read', async () => {
      const store = await signedIn(
        [
          ['o1', 'member'],
          ['o2', 'member'],
          ['o3', 'member'],
        ],
        { o1: org('Kept'), o2: null },
      );
      listeners.get('organizations/o3')!.fail(new Error('permission-denied'));
      await settle();

      expect(store.organizations()?.map((o) => o.id)).toEqual(['o1']);
    });

    it('orders organizations with the same name by id', async () => {
      const store = await signedIn(
        [
          ['b', 'member'],
          ['a', 'member'],
        ],
        { a: org('Same'), b: org('Same') },
      );

      expect(store.organizations()?.map((o) => o.id)).toEqual(['a', 'b']);
    });
  });

  describe('the current organization', () => {
    it("starts in the person's own organization, if they have one", async () => {
      const store = await signedIn(
        [
          ['ada', 'owner'],
          ['o1', 'member'],
        ],
        { ada: org("Ada's organization", 'ada'), o1: org('Acme') },
      );

      expect(store.currentOrgId()).toBe('ada');
      expect(store.isReady()).toBe(true);
      expect(store.canSwitch()).toBe(true);
      expect(store.isOwner()).toBe(true);
    });

    it('otherwise starts in the first by name', async () => {
      const store = await signedIn(
        [
          ['o1', 'member'],
          ['o2', 'member'],
        ],
        { o1: org('Zeta'), o2: org('Acme') },
      );

      expect(store.currentOrg()?.name).toBe('Acme');
    });

    it('switches, and remembers the switch on this device', async () => {
      const store = await signedIn(
        [
          ['o1', 'member'],
          ['o2', 'admin'],
        ],
        { o1: org('Acme'), o2: org('Beta') },
      );

      store.switchTo('o2');
      await settle();

      expect(store.currentOrgId()).toBe('o2');
      expect(store.role()).toBe('admin');
      expect(localStorage.getItem(`${CURRENT_ORG_KEY}.ada`)).toBe('o2');
    });

    it('starts where the person last worked, if they still belong there', async () => {
      localStorage.setItem(`${CURRENT_ORG_KEY}.ada`, 'o2');
      const store = await signedIn(
        [
          ['o1', 'member'],
          ['o2', 'member'],
        ],
        { o1: org('Acme'), o2: org('Beta') },
      );
      expect(store.currentOrgId()).toBe('o2');
    });

    it('falls back when the one picked last is no longer theirs', async () => {
      localStorage.setItem(`${CURRENT_ORG_KEY}.ada`, 'gone');
      const store = await signedIn([['o1', 'member']], { o1: org('Acme') });

      expect(store.currentOrgId()).toBe('o1');
      expect(store.canSwitch()).toBe(false);
      // Its members are still on their way.
      expect(store.membersLoaded()).toBe(false);
      expect(store.members()).toEqual([]);
      expect(store.memberIds().size).toBe(0);
    });

    it('does not remember a switch made while signed out', async () => {
      const store = TestBed.inject(OrganizationStore);
      await settle();

      store.switchTo('o1');

      expect(localStorage.length).toBe(0);
    });
  });

  describe('permissions', () => {
    it("gives a built-in role's permissions", async () => {
      const store = await signedIn([['o1', 'member']], { o1: org('Acme') });

      expect(store.can('rooms.book')).toBe(true);
      expect(store.can('members.add')).toBe(false);
      expect(store.isOwner()).toBe(false);
    });

    it("gives a custom role's permissions, and lists custom roles by name", async () => {
      const store = await signedIn([['o1', 'r-guests']], { o1: org('Acme') });
      emit('organizations/o1/roles', {
        docs: [
          plainDoc('r-guests', { name: 'Guests', permissions: ['rooms.book'] }),
          plainDoc('r-admins', { name: 'Admins too', permissions: [] }),
        ],
      });
      await settle();

      expect(store.customRoles().map((r) => r.name)).toEqual(['Admins too', 'Guests']);
      expect(store.can('rooms.book')).toBe(true);
      expect(store.can('boards.create')).toBe(false);
    });
  });

  describe('members', () => {
    it('lists everyone by role, strongest first, then by name, with their profiles', async () => {
      userService.getUsersByIds.mockResolvedValue([
        { id: 'ada', displayName: 'Ada', email: 'ada@example.com', photoURL: 'ada.png' },
        { id: 'bob', displayName: '', email: 'bob@example.com' },
        { id: 'cy', displayName: 'Cy', email: 'cy@example.com' },
        { id: 'di', displayName: 'Di', email: 'di@example.com' },
      ]);
      const store = await signedIn([['o1', 'admin']], { o1: org('Acme') });
      emit('organizations/o1/roles', {
        docs: [plainDoc('r-guests', { name: 'Guests', permissions: [] })],
      });
      emit('organizations/o1/members', {
        docs: [
          plainDoc('di', { uid: 'di', role: 'r-guests' }),
          plainDoc('cy', { uid: 'cy', role: 'member' }),
          plainDoc('bob', { uid: 'bob', role: 'member' }),
          plainDoc('ada', { uid: 'ada', role: 'admin' }),
          plainDoc('zed', { uid: 'zed', role: 'r-gone' }),
        ],
      });
      await settle();

      expect(store.members()).toEqual([
        {
          id: 'ada',
          name: 'Ada',
          email: 'ada@example.com',
          photoURL: 'ada.png',
          role: 'admin',
          roleName: 'Admin',
        },
        {
          id: 'bob',
          name: 'bob@example.com',
          email: 'bob@example.com',
          photoURL: null,
          role: 'member',
          roleName: 'Member',
        },
        {
          id: 'cy',
          name: 'Cy',
          email: 'cy@example.com',
          photoURL: null,
          role: 'member',
          roleName: 'Member',
        },
        {
          id: 'di',
          name: 'Di',
          email: 'di@example.com',
          photoURL: null,
          role: 'r-guests',
          roleName: 'Guests',
        },
        {
          id: 'zed',
          name: 'Unknown user',
          email: '',
          photoURL: null,
          role: 'r-gone',
          roleName: 'No role',
        },
      ]);
      expect(store.memberIds()).toEqual(new Set(['di', 'cy', 'bob', 'ada', 'zed']));
      expect(userService.getUsersByIds).toHaveBeenCalledWith(['ada', 'bob', 'cy', 'di', 'zed']);
    });

    it("names everyone as unknown when their profiles can't be read", async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      userService.getUsersByIds.mockRejectedValue(new Error('offline'));
      const store = await signedIn([['o1', 'admin']], { o1: org('Acme') });
      emit('organizations/o1/members', {
        docs: [plainDoc('ada', { uid: 'ada', role: 'admin' })],
      });
      await settle();

      expect(store.members()[0]?.name).toBe('Unknown user');
    });
  });

  describe('invitations', () => {
    it("lists the current organization's invitations by address, once they load", async () => {
      const store = await signedIn([['o1', 'admin']], { o1: org('Acme') });
      expect(store.invites()).toBeUndefined();

      emit('organizations/o1/invites', {
        docs: [
          plainDoc('zoe@example.com', { email: 'zoe@example.com', role: 'member' }),
          plainDoc('al@example.com', { email: 'al@example.com', role: 'roomManager' }),
        ],
      });
      await settle();

      expect(store.invites()?.map((invite) => invite.email)).toEqual([
        'al@example.com',
        'zoe@example.com',
      ]);
    });
  });

  describe('setting up at sign-in', () => {
    it('takes up invitations to a verified address, carrying on past one that fails', async () => {
      const failure = vi.spyOn(console, 'error').mockImplementation(() => {});
      const first = { id: 'ada@example.com', role: 'member' };
      const second = { id: 'ada@example.com', role: 'admin' };
      organizationService.invitesFor.mockResolvedValue([
        { orgId: 'o1', invite: first },
        { orgId: 'o2', invite: second },
      ]);
      organizationService.acceptInvite.mockRejectedValueOnce(new Error('withdrawn'));

      TestBed.inject(OrganizationStore);
      user.set(ada);
      await settle();

      expect(organizationService.invitesFor).toHaveBeenCalledWith('ada@example.com');
      expect(organizationService.acceptInvite).toHaveBeenCalledWith('o1', first, 'ada');
      expect(organizationService.acceptInvite).toHaveBeenCalledWith('o2', second, 'ada');
      expect(failure).toHaveBeenCalledWith(
        'Failed to join an organization by invitation:',
        expect.any(Error),
      );
      expect(organizationService.createOrganization).not.toHaveBeenCalled();
    });

    it("skips invitations for an address that isn't verified", async () => {
      TestBed.inject(OrganizationStore);
      user.set({ ...ada, emailVerified: false });
      await settle();

      expect(organizationService.invitesFor).not.toHaveBeenCalled();
      expect(organizationService.membershipIds).toHaveBeenCalledWith('ada');
    });

    it('makes a person who belongs nowhere an organization of their own, at their uid', async () => {
      organizationService.membershipIds.mockResolvedValue([]);

      TestBed.inject(OrganizationStore);
      user.set(ada);
      await settle();

      expect(organizationService.createOrganization).toHaveBeenCalledWith(
        { name: "Ada's organization", color: '#6366f1' },
        'ada',
        'ada',
      );
    });

    it('makes it at a new id when their uid is taken', async () => {
      organizationService.membershipIds.mockResolvedValue([]);
      organizationService.createOrganization.mockRejectedValueOnce(new Error('denied'));

      TestBed.inject(OrganizationStore);
      user.set({ ...ada, email: null, displayName: null });
      await settle();

      expect(organizationService.createOrganization).toHaveBeenLastCalledWith(
        { name: 'My organization', color: '#6366f1' },
        'ada',
      );
    });

    it('makes none when another tab made it meanwhile', async () => {
      organizationService.membershipIds.mockResolvedValueOnce([]).mockResolvedValueOnce(['ada']);
      organizationService.createOrganization.mockRejectedValueOnce(new Error('exists'));

      TestBed.inject(OrganizationStore);
      user.set(ada);
      await settle();

      expect(organizationService.createOrganization).toHaveBeenCalledTimes(1);
    });

    it('logs a setup that fails', async () => {
      const failure = vi.spyOn(console, 'error').mockImplementation(() => {});
      organizationService.invitesFor.mockRejectedValue(new Error('offline'));

      TestBed.inject(OrganizationStore);
      user.set(ada);
      await settle();

      expect(failure).toHaveBeenCalledWith('Failed to set up organizations:', expect.any(Error));
    });

    it('sets up once per person, and again after someone signs in anew', async () => {
      TestBed.inject(OrganizationStore);
      user.set(ada);
      await settle();
      user.set({ ...ada });
      await settle();
      expect(organizationService.membershipIds).toHaveBeenCalledTimes(1);

      user.set(null);
      await settle();
      user.set(ada);
      await settle();
      expect(organizationService.membershipIds).toHaveBeenCalledTimes(2);
    });
  });
});
