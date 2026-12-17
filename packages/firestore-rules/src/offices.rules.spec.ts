import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  FieldPath,
  getDoc,
  getDocs,
  query,
  setDoc,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

const rules = readFileSync(
  fileURLToPath(new URL('../../../firestore.rules', import.meta.url)),
  'utf8',
);

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-board', firestore: { rules } });
});

afterAll(async () => {
  await env.cleanup();
});

const OFFICE_ID = 'hq';
const ORG = 'acme';

/**
 * Acme's people: the built-in roles, a custom role that runs offices alone,
 * and one that books rooms alone. `stranger` is in another organization.
 */
const MEMBERS: Record<string, string> = {
  owner: 'owner',
  admin: 'admin',
  manager: 'roomManager',
  member: 'member',
  'office-runner': 'r-offices',
  booker: 'r-bookers',
};

const office = {
  name: 'HQ',
  orgId: ORG,
  timeZone: 'Europe/London',
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

const room = {
  name: 'Boardroom',
  capacity: 8,
  floor: '2nd floor',
  amenities: ['display'],
  order: 'a0',
  privacy: 'organizer',
  checkIn: { required: false, releaseAfterMinutes: 10, opensMinutesBefore: 5 },
  walkUp: { enabled: true, anonymous: false, maxMinutes: 60 },
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

function db(uid: string | null): Firestore {
  return (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).firestore();
}

const officeRef = (uid: string | null, id = OFFICE_ID) => doc(db(uid), 'offices', id);
const roomRef = (uid: string | null, id = 'boardroom') =>
  doc(db(uid), 'offices', OFFICE_ID, 'rooms', id);

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const admin = context.firestore();
    await setDoc(doc(admin, 'organizations', ORG), { name: 'Acme', ownerId: 'owner' });
    for (const [uid, role] of Object.entries(MEMBERS)) {
      await setDoc(doc(admin, 'organizations', ORG, 'members', uid), { uid, role });
    }
    await setDoc(doc(admin, 'organizations', ORG, 'roles', 'r-offices'), {
      name: 'Office runners',
      permissions: ['offices.manage'],
    });
    await setDoc(doc(admin, 'organizations', ORG, 'roles', 'r-bookers'), {
      name: 'Bookers',
      permissions: ['rooms.book'],
    });
    await setDoc(doc(admin, 'organizations', 'umbrella'), {
      name: 'Umbrella',
      ownerId: 'stranger',
    });
    await setDoc(doc(admin, 'organizations', 'umbrella', 'members', 'stranger'), {
      uid: 'stranger',
      role: 'owner',
    });
    await setDoc(doc(admin, 'offices', OFFICE_ID), office);
    await setDoc(doc(admin, 'offices', OFFICE_ID, 'rooms', 'boardroom'), room);
  });
});

describe('offices: create', () => {
  const newOffice = {
    name: 'Studio',
    orgId: ORG,
    timeZone: 'Europe/London',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it('lets roles that manage offices create one in the organization', async () => {
    await assertSucceeds(setDoc(officeRef('admin', 'studio'), newOffice));
    await assertSucceeds(setDoc(officeRef('office-runner', 'annex'), newOffice));
  });

  it("refuses roles that can't manage offices, and people outside the organization", async () => {
    await assertFails(setDoc(officeRef('manager', 'studio'), newOffice));
    await assertFails(setDoc(officeRef('member', 'studio'), newOffice));
    await assertFails(setDoc(officeRef('stranger', 'studio'), newOffice));
    await assertFails(setDoc(officeRef(null, 'studio'), newOffice));
  });

  it('refuses an office in no organization, or one with facilities of its own', async () => {
    const { orgId: _, ...inNoOrganization } = newOffice;
    await assertFails(setDoc(officeRef('admin', 'studio'), inNoOrganization));
    await assertFails(
      setDoc(officeRef('admin', 'studio'), { ...newOffice, facilities: { 'f-zoom': 'Zoom' } }),
    );
  });

  it('refuses an empty name, or fields from before organizations ran offices', async () => {
    await assertFails(setDoc(officeRef('admin', 'studio'), { ...newOffice, name: '' }));
    await assertFails(setDoc(officeRef('admin', 'studio'), { ...newOffice, memberIds: ['admin'] }));
  });
});

describe('offices: read', () => {
  it('lets everyone in the organization read the office', async () => {
    await assertSucceeds(getDoc(officeRef('member')));
    await assertSucceeds(getDoc(officeRef('booker')));
  });

  it('hides the office from everyone else', async () => {
    await assertFails(getDoc(officeRef('stranger')));
    await assertFails(getDoc(officeRef(null)));
  });

  it("lets someone list their organization's offices", async () => {
    const offices = collection(db('member'), 'offices');
    await assertSucceeds(getDocs(query(offices, where('orgId', '==', ORG))));
    await assertFails(getDocs(query(offices, where('orgId', '==', 'umbrella'))));
    await assertFails(getDocs(offices));
  });
});

describe('offices: update', () => {
  it('lets roles that manage offices rename it and change its time zone', async () => {
    await assertSucceeds(updateDoc(officeRef('admin'), { name: 'Head office' }));
    await assertSucceeds(updateDoc(officeRef('office-runner'), { timeZone: 'Europe/Paris' }));
  });

  it("refuses roles that can't, and people outside the organization", async () => {
    await assertFails(updateDoc(officeRef('manager'), { name: 'Head office' }));
    await assertFails(updateDoc(officeRef('member'), { name: 'Head office' }));
    await assertFails(updateDoc(officeRef('stranger'), { name: 'Head office' }));
  });

  it('never moves the office to another organization, or takes unknown fields', async () => {
    await assertFails(updateDoc(officeRef('owner'), { orgId: 'umbrella' }));
    await assertFails(updateDoc(officeRef('owner'), { memberIds: ['owner'] }));
    await assertFails(updateDoc(officeRef('owner'), { name: '' }));
  });

  it('lets an office connected to Google be edited, but not its connection', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'offices', OFFICE_ID), {
        google: { email: 'rooms@acme.test', status: 'connected', connectedBy: 'admin' },
      });
    });
    await assertSucceeds(updateDoc(officeRef('admin'), { name: 'Head office' }));
    await assertFails(updateDoc(officeRef('admin'), { google: null }));
  });

  it('lets an office still carrying fields from before organizations be edited', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'offices', OFFICE_ID), {
        ownerId: 'owner',
        memberIds: ['owner'],
        adminIds: [],
      });
    });
    await assertSucceeds(updateDoc(officeRef('admin'), { name: 'Head office' }));
    await assertFails(updateDoc(officeRef('admin'), { memberIds: ['owner', 'admin'] }));
  });
});

describe('offices: facilities', () => {
  const facilities = (uid: string, value: Record<string, string>) =>
    updateDoc(officeRef(uid), { facilities: value, updatedAt: serverTimestamp() });

  it('lets roles that manage rooms or offices change its facilities', async () => {
    await assertSucceeds(facilities('manager', { 'f-zoom': 'Zoom Room' }));
    await assertSucceeds(
      updateDoc(officeRef('manager'), { [`facilities.f-coffee`]: 'Coffee machine' }),
    );
    await assertSucceeds(
      updateDoc(officeRef('manager'), new FieldPath('facilities', 'f-zoom'), deleteField()),
    );
    await assertSucceeds(facilities('office-runner', {}));
  });

  it('keeps room managers to the facilities, and holds the office to 30 of them', async () => {
    await assertFails(updateDoc(officeRef('manager'), { facilities: {}, name: 'Head office' }));
    await assertFails(facilities('member', { 'f-zoom': 'Zoom Room' }));
    await assertFails(
      facilities(
        'manager',
        Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`f-${i}`, `Facility ${i}`])),
      ),
    );
  });
});

describe('offices: delete', () => {
  function deleteWithTombstone(uid: string, tombstone: Record<string, unknown> = {}) {
    const firestore = db(uid);
    const batch = writeBatch(firestore);
    batch.delete(doc(firestore, 'offices', OFFICE_ID));
    batch.set(doc(firestore, 'deletedOffices', OFFICE_ID), {
      deletedAt: serverTimestamp(),
      ...tombstone,
    });
    return batch.commit();
  }

  it('lets only roles that manage offices delete one, retiring its id', async () => {
    await assertFails(deleteWithTombstone('manager'));
    await assertFails(deleteWithTombstone('stranger'));
    await assertSucceeds(deleteWithTombstone('office-runner'));
  });

  it('refuses a delete without a tombstone, or a tombstone without a delete', async () => {
    await assertFails(deleteDoc(officeRef('owner')));
    await assertFails(
      setDoc(doc(db('owner'), 'deletedOffices', OFFICE_ID), { deletedAt: serverTimestamp() }),
    );
  });

  it('refuses a tombstone with other fields', async () => {
    await assertFails(deleteWithTombstone('owner', { by: 'owner' }));
  });

  it("refuses a new office at a deleted office's id, so its rooms stay private", async () => {
    await deleteWithTombstone('owner');
    await assertFails(setDoc(officeRef('admin'), office));
  });
});

describe('rooms', () => {
  it('lets everyone in the organization read rooms', async () => {
    await assertSucceeds(getDoc(roomRef('member')));
    await assertSucceeds(getDocs(collection(db('booker'), 'offices', OFFICE_ID, 'rooms')));
  });

  it('hides rooms from people outside the organization', async () => {
    await assertFails(getDoc(roomRef('stranger')));
  });

  it('lets roles that manage rooms create, edit and delete them', async () => {
    await assertSucceeds(setDoc(roomRef('manager', 'focus'), { ...room, name: 'Focus room' }));
    await assertSucceeds(
      updateDoc(roomRef('admin', 'focus'), { capacity: 2, customFacilities: ['f-zoom'] }),
    );
    await assertSucceeds(deleteDoc(roomRef('manager', 'focus')));
  });

  it("refuses roles that can't manage rooms, managing offices included", async () => {
    for (const uid of ['member', 'office-runner', 'stranger']) {
      await assertFails(setDoc(roomRef(uid, 'focus'), room));
      await assertFails(updateDoc(roomRef(uid), { capacity: 20 }));
      await assertFails(deleteDoc(roomRef(uid)));
    }
  });

  it('refuses someone who has left the organization', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await deleteDoc(doc(context.firestore(), 'organizations', ORG, 'members', 'manager'));
    });
    await assertFails(getDoc(roomRef('manager')));
    await assertFails(updateDoc(roomRef('manager'), { capacity: 20 }));
  });

  it('accepts the newer built-in facilities and a short list of custom ones', async () => {
    const amenities = ['projector', 'speakerphone', 'screen-sharing', 'air-conditioning'];
    await assertSucceeds(updateDoc(roomRef('admin'), { amenities }));
    await assertSucceeds(updateDoc(roomRef('admin'), { customFacilities: ['f-zoom', 'f-gone'] }));
    await assertFails(updateDoc(roomRef('admin'), { customFacilities: 'f-zoom' }));
    await assertFails(
      updateDoc(roomRef('admin'), {
        customFacilities: Array.from({ length: 21 }, (_, i) => `f-${i}`),
      }),
    );
  });

  it('validates room fields', async () => {
    await assertFails(setDoc(roomRef('admin', 'bad'), { ...room, capacity: 0 }));
    await assertFails(setDoc(roomRef('admin', 'bad'), { ...room, capacity: 2.5 }));
    await assertFails(setDoc(roomRef('admin', 'bad'), { ...room, name: '' }));
    await assertFails(setDoc(roomRef('admin', 'bad'), { ...room, privacy: 'public' }));
    await assertFails(setDoc(roomRef('admin', 'bad'), { ...room, amenities: ['hot-tub'] }));
    await assertFails(updateDoc(roomRef('admin'), { amenities: ['display', 'hot-tub'] }));
    await assertFails(
      setDoc(roomRef('admin', 'bad'), { ...room, walkUp: { ...room.walkUp, maxMinutes: 120 } }),
    );
    await assertFails(
      setDoc(roomRef('admin', 'bad'), {
        ...room,
        checkIn: { ...room.checkIn, releaseAfterMinutes: 0 },
      }),
    );
  });

  it('keeps server-managed fields out of client writes', async () => {
    await assertFails(setDoc(roomRef('admin', 'bad'), { ...room, bookingSeq: 0 }));
    await assertFails(updateDoc(roomRef('admin'), { displayKeys: [] }));
    await assertFails(updateDoc(roomRef('owner'), { doorTokenVersion: 0 }));
    await assertFails(
      updateDoc(roomRef('owner'), { calendar: { id: 'c', name: 'C', access: 'owner' } }),
    );
  });

  it('lets admins edit a room that has display keys and rotated door links', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'offices', OFFICE_ID, 'rooms', 'boardroom'), {
        displayKeys: [{ id: 'k1', label: 'Door', last4: 'abcd', createdAt: new Date(0) }],
        doorTokenVersion: 2,
        bookingSeq: 5,
        calendar: { id: 'c', name: 'C', access: 'owner' },
      });
    });
    await assertSucceeds(updateDoc(roomRef('admin'), { capacity: 10 }));
  });
});

describe('server-only collections', () => {
  it("keeps keys, push addresses, rate limits and Google state out of every client's reach", async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      const admin = context.firestore();
      await setDoc(doc(admin, 'roomKeys', 'hash'), { officeId: OFFICE_ID, roomId: 'boardroom' });
      await setDoc(doc(admin, 'frameHooks', 'hash'), { officeId: OFFICE_ID, roomId: 'boardroom' });
      await setDoc(doc(admin, 'rateLimits', 'hash'), { count: 1 });
      await setDoc(doc(admin, 'googleConnections', 'hash'), { officeId: OFFICE_ID });
      await setDoc(doc(admin, 'googleOAuthStates', 'hash'), { officeId: OFFICE_ID });
      await setDoc(doc(admin, 'calendarSync', 'hash'), { officeId: OFFICE_ID });
      await setDoc(doc(admin, 'calendarChannels', 'hash'), { officeId: OFFICE_ID });
    });
    for (const path of [
      'roomKeys',
      'frameHooks',
      'rateLimits',
      'googleConnections',
      'googleOAuthStates',
      'calendarSync',
      'calendarChannels',
    ]) {
      await assertFails(getDoc(doc(db('owner'), path, 'hash')));
      await assertFails(getDocs(collection(db('owner'), path)));
      await assertFails(setDoc(doc(db('owner'), path, 'mine'), { officeId: OFFICE_ID }));
    }
  });
});

describe('bookings', () => {
  const bookingRef = (uid: string | null) =>
    doc(db(uid), 'offices', OFFICE_ID, 'bookings', 'booking-1');

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'offices', OFFICE_ID, 'bookings', 'booking-1'), {
        roomId: 'boardroom',
        title: 'Planning',
        status: 'confirmed',
      });
    });
  });

  it('lets everyone in the organization read bookings', async () => {
    await assertSucceeds(getDoc(bookingRef('member')));
    await assertSucceeds(getDocs(collection(db('member'), 'offices', OFFICE_ID, 'bookings')));
  });

  it('hides bookings from people outside the organization', async () => {
    await assertFails(getDoc(bookingRef('stranger')));
  });

  it('refuses every client write, even from the owner', async () => {
    await assertFails(setDoc(doc(db('owner'), 'offices', OFFICE_ID, 'bookings', 'new'), {}));
    await assertFails(updateDoc(bookingRef('owner'), { status: 'cancelled' }));
    await assertFails(deleteDoc(bookingRef('owner')));
  });
});
