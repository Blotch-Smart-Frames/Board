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

const office = {
  name: 'HQ',
  ownerId: 'owner',
  memberIds: ['owner', 'admin', 'member'],
  adminIds: ['admin'],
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
    await setDoc(doc(admin, 'offices', OFFICE_ID), office);
    await setDoc(doc(admin, 'offices', OFFICE_ID, 'rooms', 'boardroom'), room);
  });
});

describe('offices: create', () => {
  const newOffice = {
    name: 'Studio',
    ownerId: 'alice',
    memberIds: ['alice'],
    adminIds: [],
    timeZone: 'Europe/London',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it('lets a signed-in user create an office they own', async () => {
    await assertSucceeds(setDoc(officeRef('alice', 'studio'), newOffice));
  });

  it('refuses signed-out users', async () => {
    await assertFails(setDoc(officeRef(null, 'studio'), newOffice));
  });

  it('refuses an office owned by someone else', async () => {
    await assertFails(setDoc(officeRef('bob', 'studio'), newOffice));
  });

  it('refuses an office that starts with other members or admins', async () => {
    await assertFails(
      setDoc(officeRef('alice', 'studio'), { ...newOffice, memberIds: ['alice', 'bob'] }),
    );
    await assertFails(setDoc(officeRef('alice', 'studio'), { ...newOffice, adminIds: ['alice'] }));
  });

  it('refuses an office that starts with room managers or facilities of its own', async () => {
    await assertSucceeds(
      setDoc(officeRef('alice', 'studio'), { ...newOffice, roomManagerIds: [], facilities: {} }),
    );
    await assertFails(
      setDoc(officeRef('alice', 'other'), { ...newOffice, roomManagerIds: ['alice'] }),
    );
    await assertFails(
      setDoc(officeRef('alice', 'other'), { ...newOffice, facilities: { 'f-zoom': 'Zoom Room' } }),
    );
  });

  it('refuses an empty name or an unknown field', async () => {
    await assertFails(setDoc(officeRef('alice', 'studio'), { ...newOffice, name: '' }));
    await assertFails(setDoc(officeRef('alice', 'studio'), { ...newOffice, google: null }));
  });
});

describe('offices: read', () => {
  it('lets members read the office', async () => {
    await assertSucceeds(getDoc(officeRef('member')));
  });

  it('hides the office from everyone else', async () => {
    await assertFails(getDoc(officeRef('stranger')));
    await assertFails(getDoc(officeRef(null)));
  });

  it("lets a member list the offices they're in", async () => {
    await assertSucceeds(
      getDocs(
        query(collection(db('member'), 'offices'), where('memberIds', 'array-contains', 'member')),
      ),
    );
  });

  it('refuses listing offices without the membership filter', async () => {
    await assertFails(getDocs(collection(db('member'), 'offices')));
  });
});

describe('offices: update', () => {
  it('lets the owner and admins rename the office', async () => {
    await assertSucceeds(updateDoc(officeRef('owner'), { name: 'Head office' }));
    await assertSucceeds(updateDoc(officeRef('admin'), { timeZone: 'America/New_York' }));
  });

  it('refuses members and strangers', async () => {
    await assertFails(updateDoc(officeRef('member'), { name: 'Mine now' }));
    await assertFails(updateDoc(officeRef('stranger'), { name: 'Mine now' }));
  });

  it('lets an admin add and remove members', async () => {
    await assertSucceeds(
      updateDoc(officeRef('admin'), { memberIds: ['owner', 'admin', 'member', 'new'] }),
    );
    await assertSucceeds(updateDoc(officeRef('admin'), { memberIds: ['owner', 'admin', 'new'] }));
  });

  it('lets only the owner choose admins', async () => {
    await assertFails(updateDoc(officeRef('admin'), { adminIds: ['admin', 'member'] }));
    await assertSucceeds(updateDoc(officeRef('owner'), { adminIds: ['admin', 'member'] }));
  });

  it('stops an admin removing another admin or the owner', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'offices', OFFICE_ID), {
        adminIds: ['admin', 'member'],
      });
    });
    await assertFails(updateDoc(officeRef('admin'), { memberIds: ['owner', 'admin'] }));
    await assertFails(updateDoc(officeRef('admin'), { memberIds: ['admin', 'member'] }));
  });

  it('lets the owner remove an admin from the office', async () => {
    await assertSucceeds(
      updateDoc(officeRef('owner'), { memberIds: ['owner', 'member'], adminIds: [] }),
    );
  });

  it('keeps admins a subset of members', async () => {
    await assertFails(updateDoc(officeRef('owner'), { adminIds: ['admin', 'stranger'] }));
  });

  it('never lets anyone transfer or drop the owner', async () => {
    await assertFails(updateDoc(officeRef('admin'), { ownerId: 'admin' }));
    await assertFails(updateDoc(officeRef('owner'), { memberIds: ['admin', 'member'] }));
  });

  it('refuses unknown fields', async () => {
    await assertFails(updateDoc(officeRef('owner'), { google: { email: 'x@example.com' } }));
  });

  it('lets admins edit an office connected to Google, but not its connection', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'offices', OFFICE_ID), {
        google: { email: 'rooms@example.com', status: 'connected', connectedBy: 'owner' },
      });
    });
    await assertSucceeds(updateDoc(officeRef('admin'), { name: 'Renamed' }));
    await assertFails(updateDoc(officeRef('owner'), { 'google.email': 'someone@example.com' }));
    await assertFails(updateDoc(officeRef('owner'), { google: null }));
  });

  it('lets a member leave the office', async () => {
    await assertSucceeds(updateDoc(officeRef('member'), { memberIds: ['owner', 'admin'] }));
  });

  it('lets an admin leave, dropping their admin role too', async () => {
    await assertSucceeds(
      updateDoc(officeRef('admin'), { memberIds: ['owner', 'member'], adminIds: [] }),
    );
  });

  it('refuses a member padding the member list with duplicates as they leave', async () => {
    await assertFails(
      updateDoc(officeRef('member'), {
        memberIds: [...Array.from({ length: 501 }, () => 'owner'), 'admin'],
      }),
    );
    await assertFails(updateDoc(officeRef('member'), { memberIds: ['owner', 'admin', 'owner'] }));
  });

  it('refuses an admin listing anyone twice', async () => {
    await assertFails(
      updateDoc(officeRef('owner'), { memberIds: ['owner', 'admin', 'member', 'member'] }),
    );
    await assertFails(updateDoc(officeRef('owner'), { adminIds: ['admin', 'admin'] }));
  });

  it('refuses a member removing someone else or changing anything while leaving', async () => {
    await assertFails(updateDoc(officeRef('member'), { memberIds: ['owner', 'member'] }));
    await assertFails(
      updateDoc(officeRef('member'), { memberIds: ['owner', 'admin'], name: 'Bye' }),
    );
  });
});

describe('offices: room managers', () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'offices', OFFICE_ID), {
        memberIds: ['owner', 'admin', 'member', 'manager'],
        roomManagerIds: ['manager'],
        facilities: { 'f-zoom': 'Zoom Room' },
      });
    });
  });

  it('lets the owner and admins make someone a room manager, and take it away', async () => {
    await assertSucceeds(updateDoc(officeRef('admin'), { roomManagerIds: ['manager', 'member'] }));
    await assertSucceeds(updateDoc(officeRef('owner'), { roomManagerIds: [] }));
  });

  it('refuses members and room managers choosing room managers', async () => {
    await assertFails(updateDoc(officeRef('member'), { roomManagerIds: ['manager', 'member'] }));
    await assertFails(updateDoc(officeRef('manager'), { roomManagerIds: ['manager', 'member'] }));
    await assertFails(updateDoc(officeRef('manager'), { roomManagerIds: [] }));
  });

  it('keeps room managers to members who are neither the owner nor an admin', async () => {
    await assertFails(updateDoc(officeRef('owner'), { roomManagerIds: ['manager', 'stranger'] }));
    await assertFails(updateDoc(officeRef('owner'), { roomManagerIds: ['manager', 'admin'] }));
    await assertFails(updateDoc(officeRef('owner'), { roomManagerIds: ['manager', 'owner'] }));
    await assertFails(updateDoc(officeRef('owner'), { roomManagerIds: ['manager', 'manager'] }));
  });

  it('lets the owner make a room manager an admin in one change', async () => {
    await assertFails(updateDoc(officeRef('owner'), { adminIds: ['admin', 'manager'] }));
    await assertSucceeds(
      updateDoc(officeRef('owner'), { adminIds: ['admin', 'manager'], roomManagerIds: [] }),
    );
  });

  it("lets a room manager change the office's facilities, and nothing else", async () => {
    const facilities = { 'f-zoom': 'Zoom Room', 'f-coffee': 'Coffee machine' };
    await assertSucceeds(updateDoc(officeRef('manager'), { facilities }));
    await assertFails(updateDoc(officeRef('manager'), { name: 'Rooms HQ' }));
    await assertFails(updateDoc(officeRef('manager'), { facilities: {}, name: 'Rooms HQ' }));
    await assertFails(
      updateDoc(officeRef('manager'), {
        memberIds: ['owner', 'admin', 'member', 'manager', 'new'],
      }),
    );
    await assertFails(updateDoc(officeRef('manager'), { adminIds: ['admin', 'manager'] }));
  });

  it('lets a room manager add, rename and remove facilities one at a time', async () => {
    const facility = (id: string) => new FieldPath('facilities', id);
    await assertSucceeds(
      updateDoc(
        officeRef('manager'),
        facility('f-coffee'),
        'Coffee machine',
        facility('f-zoom'),
        deleteField(),
        'updatedAt',
        serverTimestamp(),
      ),
    );
    await assertSucceeds(updateDoc(officeRef('manager'), facility('f-coffee'), 'Coffee'));
    await assertFails(updateDoc(officeRef('member'), facility('f-tv'), 'Big TV'));
    await assertFails(
      updateDoc(officeRef('manager'), facility('f-tv'), 'Big TV', 'name', 'Rooms HQ'),
    );
  });

  it('refuses members changing the facilities, and holds the office to 30 of them', async () => {
    await assertFails(updateDoc(officeRef('member'), { facilities: {} }));
    const many = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`f-${i}`, `Thing ${i}`]));
    await assertFails(updateDoc(officeRef('admin'), { facilities: many }));
    await assertFails(updateDoc(officeRef('admin'), { facilities: ['Zoom Room'] }));
    delete many['f-30'];
    await assertSucceeds(updateDoc(officeRef('admin'), { facilities: many }));
  });

  it('lets a room manager leave, dropping the role too', async () => {
    const memberIds = ['owner', 'admin', 'member'];
    await assertFails(updateDoc(officeRef('manager'), { memberIds }));
    await assertSucceeds(updateDoc(officeRef('manager'), { memberIds, roomManagerIds: [] }));
  });

  it('lets an admin remove a room manager from the office', async () => {
    await assertSucceeds(
      updateDoc(officeRef('admin'), {
        memberIds: ['owner', 'admin', 'member'],
        roomManagerIds: [],
      }),
    );
  });

  it('lets a member leave an office that has never had a room manager', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'offices', OFFICE_ID), office);
    });
    await assertSucceeds(
      updateDoc(officeRef('member'), { memberIds: ['owner', 'admin'], roomManagerIds: [] }),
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

  it('lets only the owner delete the office, retiring its id', async () => {
    await assertFails(deleteWithTombstone('admin'));
    await assertSucceeds(deleteWithTombstone('owner'));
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
    await assertFails(
      setDoc(officeRef('member'), {
        ...office,
        ownerId: 'member',
        memberIds: ['member'],
        adminIds: [],
      }),
    );
  });
});

describe('rooms', () => {
  it('lets members read rooms', async () => {
    await assertSucceeds(getDoc(roomRef('member')));
    await assertSucceeds(getDocs(collection(db('member'), 'offices', OFFICE_ID, 'rooms')));
  });

  it('hides rooms from non-members', async () => {
    await assertFails(getDoc(roomRef('stranger')));
  });

  it('lets admins create, edit and delete rooms', async () => {
    await assertSucceeds(setDoc(roomRef('admin', 'focus'), { ...room, name: 'Focus room' }));
    await assertSucceeds(updateDoc(roomRef('owner', 'focus'), { capacity: 2 }));
    await assertSucceeds(deleteDoc(roomRef('admin', 'focus')));
  });

  it('refuses members managing rooms', async () => {
    await assertFails(setDoc(roomRef('member', 'focus'), room));
    await assertFails(updateDoc(roomRef('member'), { capacity: 20 }));
    await assertFails(deleteDoc(roomRef('member')));
  });

  it('refuses an admin who is no longer a member', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'offices', OFFICE_ID), {
        memberIds: ['owner', 'member'],
      });
    });
    await assertFails(updateDoc(roomRef('admin'), { capacity: 20 }));
  });

  describe('room managers', () => {
    const managing = (memberIds: string[]) =>
      env.withSecurityRulesDisabled(async (context) => {
        await updateDoc(doc(context.firestore(), 'offices', OFFICE_ID), {
          memberIds,
          roomManagerIds: ['manager'],
        });
      });

    it('lets room managers create, edit and delete rooms', async () => {
      await managing(['owner', 'admin', 'member', 'manager']);
      await assertSucceeds(
        setDoc(roomRef('manager', 'focus'), { ...room, customFacilities: ['f-zoom'] }),
      );
      await assertSucceeds(
        updateDoc(roomRef('manager', 'focus'), { capacity: 2, customFacilities: [] }),
      );
      await assertSucceeds(deleteDoc(roomRef('manager', 'focus')));
    });

    it('refuses a room manager who is no longer a member', async () => {
      await managing(['owner', 'admin', 'member']);
      await assertFails(updateDoc(roomRef('manager'), { capacity: 20 }));
      await assertFails(deleteDoc(roomRef('manager')));
    });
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

  it('lets members read bookings', async () => {
    await assertSucceeds(getDoc(bookingRef('member')));
    await assertSucceeds(getDocs(collection(db('member'), 'offices', OFFICE_ID, 'bookings')));
  });

  it('hides bookings from non-members', async () => {
    await assertFails(getDoc(bookingRef('stranger')));
  });

  it('refuses every client write, even from the owner', async () => {
    await assertFails(setDoc(doc(db('owner'), 'offices', OFFICE_ID, 'bookings', 'new'), {}));
    await assertFails(updateDoc(bookingRef('owner'), { status: 'cancelled' }));
    await assertFails(deleteDoc(bookingRef('owner')));
  });
});
