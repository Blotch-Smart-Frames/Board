import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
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

const ORG = 'acme';
/** An id as Firestore makes them up: 20 characters. */
const AUTO_ID = 'Zx81Qm2pLk9Vt4Rs7Hb0';

/** Can add members, change roles and remove members, but not run rooms or roles. */
const PEOPLE_ROLE = 'r-people';
/** Can make and change custom roles, and book rooms. */
const ROLES_ROLE = 'r-roles';

const members: Record<string, string> = {
  owner: 'owner',
  admin: 'admin',
  manager: 'roomManager',
  member: 'member',
  people: PEOPLE_ROLE,
  roles: ROLES_ROLE,
};

function db(uid: string | null, email?: string, verified = true): Firestore {
  if (!uid) return env.unauthenticatedContext().firestore();
  return env
    .authenticatedContext(uid, email ? { email, email_verified: verified } : {})
    .firestore();
}

const orgRef = (fs: Firestore, id = ORG) => doc(fs, 'organizations', id);
const memberRef = (fs: Firestore, uid: string, org = ORG) =>
  doc(fs, 'organizations', org, 'members', uid);
const roleRef = (fs: Firestore, id: string) => doc(fs, 'organizations', ORG, 'roles', id);
const inviteRef = (fs: Firestore, email: string) => doc(fs, 'organizations', ORG, 'invites', email);

const member = (uid: string, role: string, addedBy: string | null) => ({
  uid,
  role,
  addedBy,
  joinedAt: serverTimestamp(),
});

const role = (name: string, permissions: string[]) => ({
  name,
  permissions,
  createdAt: serverTimestamp(),
  updatedAt: serverTimestamp(),
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const admin = context.firestore();
    await setDoc(orgRef(admin), {
      name: 'Acme',
      color: '#6366f1',
      ownerId: 'owner',
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });
    for (const [uid, roleId] of Object.entries(members)) {
      await setDoc(memberRef(admin, uid), {
        uid,
        role: roleId,
        addedBy: 'owner',
        joinedAt: new Date(0),
      });
    }
    await setDoc(roleRef(admin, PEOPLE_ROLE), {
      name: 'People',
      permissions: [
        'members.add',
        'members.remove',
        'roles.assign',
        'boards.create',
        'people.addExternal',
        'rooms.book',
      ],
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });
    await setDoc(roleRef(admin, ROLES_ROLE), {
      name: 'Roles',
      permissions: ['roles.manage', 'rooms.book'],
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });
    await setDoc(inviteRef(admin, 'new@example.com'), {
      email: 'new@example.com',
      role: 'member',
      invitedBy: 'admin',
      createdAt: new Date(0),
    });
  });
});

/** Makes an organization at `id` the way the app does: with its owner's membership. */
function found(fs: Firestore, uid: string, id: string, data: Record<string, unknown> = {}) {
  const batch = writeBatch(fs);
  batch.set(orgRef(fs, id), {
    name: 'Studio',
    color: '#0ea5e9',
    ownerId: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...data,
  });
  batch.set(memberRef(fs, uid, id), member(uid, 'owner', null));
  return batch.commit();
}

describe('organizations: create', () => {
  it("makes a person's own organization at their uid, with them as its owner", async () => {
    await assertSucceeds(found(db('alice'), 'alice', 'alice'));
  });

  it('makes one at an id Firestore made up', async () => {
    await assertSucceeds(found(db('alice'), 'alice', AUTO_ID));
  });

  it("refuses one at another person's uid, or at any id of another length", async () => {
    await assertFails(found(db('alice'), 'alice', 'bob'));
    await assertFails(found(db('alice'), 'alice', 'short-id'));
  });

  it('refuses one without its owner in the same batch', async () => {
    await assertFails(
      setDoc(orgRef(db('alice'), 'alice'), {
        name: 'Studio',
        color: '#0ea5e9',
        ownerId: 'alice',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('refuses one owned by someone else, or with a bad name, color or field', async () => {
    await assertFails(found(db('alice'), 'alice', 'alice', { ownerId: 'bob' }));
    await assertFails(found(db('alice'), 'alice', 'alice', { name: '  ' }));
    await assertFails(found(db('alice'), 'alice', 'alice', { name: 'x'.repeat(81) }));
    await assertFails(found(db('alice'), 'alice', 'alice', { color: 'red' }));
    await assertFails(found(db('alice'), 'alice', 'alice', { plan: 'enterprise' }));
  });

  it('refuses a membership that claims to found an organization already there', async () => {
    await assertFails(setDoc(memberRef(db('alice'), 'alice'), member('alice', 'owner', null)));
  });

  it('refuses an id a deleted organization had', async () => {
    await env.withSecurityRulesDisabled((context) =>
      setDoc(doc(context.firestore(), 'deletedOrganizations', 'alice'), { deletedAt: new Date() }),
    );
    await assertFails(found(db('alice'), 'alice', 'alice'));
  });

  it('refuses signed-out people', async () => {
    await assertFails(found(db(null), 'alice', 'alice'));
  });
});

describe('organizations: read', () => {
  it('lets members read it, and no one else', async () => {
    await assertSucceeds(getDoc(orgRef(db('member'))));
    await assertFails(getDoc(orgRef(db('stranger'))));
    await assertFails(getDoc(orgRef(db(null))));
  });
});

describe('organizations: edit', () => {
  it('lets admins, and roles with the right, rename it and change its color', async () => {
    await assertSucceeds(updateDoc(orgRef(db('admin')), { name: 'Acme Inc', color: '#22c55e' }));
    await env.withSecurityRulesDisabled((context) =>
      updateDoc(roleRef(context.firestore(), PEOPLE_ROLE), {
        permissions: ['organization.edit'],
      }),
    );
    await assertSucceeds(updateDoc(orgRef(db('people')), { name: 'Acme Co' }));
  });

  it('refuses members without the right', async () => {
    await assertFails(updateDoc(orgRef(db('member')), { name: 'Mine now' }));
    await assertFails(updateDoc(orgRef(db('manager')), { name: 'Mine now' }));
    await assertFails(updateDoc(orgRef(db('stranger')), { name: 'Mine now' }));
  });

  it('refuses a bad name or color, or a change to anything else', async () => {
    await assertFails(updateDoc(orgRef(db('admin')), { name: '' }));
    await assertFails(updateDoc(orgRef(db('admin')), { color: '#12345' }));
    await assertFails(updateDoc(orgRef(db('admin')), { createdAt: new Date() }));
    await assertFails(updateDoc(orgRef(db('admin')), { ownerId: 'admin' }));
  });
});

describe('organizations: hand over', () => {
  function handOver(fs: Firestore, from: string, to: string, fromRole = 'admin') {
    const batch = writeBatch(fs);
    batch.update(orgRef(fs), { ownerId: to, updatedAt: serverTimestamp() });
    batch.update(memberRef(fs, to), { role: 'owner' });
    batch.update(memberRef(fs, from), { role: fromRole });
    return batch.commit();
  }

  it('lets the owner hand it to a member, staying on as an admin', async () => {
    await assertSucceeds(handOver(db('owner'), 'owner', 'member'));
  });

  it('refuses anyone but the owner', async () => {
    await assertFails(handOver(db('admin'), 'owner', 'admin'));
    await assertFails(handOver(db('admin'), 'admin', 'member'));
  });

  it('refuses handing it to someone outside it', async () => {
    await assertFails(handOver(db('owner'), 'owner', 'stranger'));
  });

  it('refuses the old owner keeping their role, or taking any other than admin', async () => {
    await assertFails(handOver(db('owner'), 'owner', 'member', 'owner'));
    await assertFails(handOver(db('owner'), 'owner', 'member', 'member'));
  });

  it('refuses making someone the owner without changing the organization', async () => {
    await assertFails(updateDoc(memberRef(db('owner'), 'member'), { role: 'owner' }));
  });
});

describe('organizations: delete', () => {
  function remove(fs: Firestore) {
    const batch = writeBatch(fs);
    batch.delete(orgRef(fs));
    batch.set(doc(fs, 'deletedOrganizations', ORG), { deletedAt: serverTimestamp() });
    return batch.commit();
  }

  it('lets the owner delete it, retiring its id', async () => {
    await assertSucceeds(remove(db('owner')));
  });

  it('refuses anyone else, and a delete without the tombstone', async () => {
    await assertFails(remove(db('admin')));
    await assertFails(deleteDoc(orgRef(db('owner'))));
  });
});

describe('members: read', () => {
  it('lets members see who else belongs, and no one outside', async () => {
    await assertSucceeds(getDoc(memberRef(db('member'), 'admin')));
    await assertFails(getDoc(memberRef(db('stranger'), 'admin')));
  });

  it("finds a person's own memberships across organizations, and no one else's", async () => {
    await assertSucceeds(
      getDocs(query(collectionGroup(db('member'), 'members'), where('uid', '==', 'member'))),
    );
    await assertFails(
      getDocs(query(collectionGroup(db('member'), 'members'), where('uid', '==', 'admin'))),
    );
  });
});

describe('members: add', () => {
  const add = (by: string, uid: string, roleId: string, addedBy = by) =>
    setDoc(memberRef(db(by), uid), member(uid, roleId, addedBy));

  it('lets admins add people with any role but the owner', async () => {
    await assertSucceeds(add('admin', 'new1', 'member'));
    await assertSucceeds(add('admin', 'new2', 'roomManager'));
    await assertSucceeds(add('admin', 'new3', 'admin'));
    await assertSucceeds(add('admin', 'new4', PEOPLE_ROLE));
    await assertFails(add('admin', 'new5', 'owner'));
  });

  it('lets a custom role add people only with roles no stronger than its own', async () => {
    await assertSucceeds(add('people', 'new1', 'member'));
    await assertFails(add('people', 'new2', 'roomManager'));
    await assertFails(add('people', 'new3', 'admin'));
  });

  it('refuses members without the right', async () => {
    await assertFails(add('member', 'new1', 'member'));
    await assertFails(add('manager', 'new1', 'member'));
    await assertFails(add('stranger', 'stranger', 'member'));
  });

  it('refuses a role the organization does not have', async () => {
    await assertFails(add('admin', 'new1', 'r-missing'));
    await assertFails(add('admin', 'new1', 'superuser'));
  });

  it('refuses a membership in someone else’s name, or with a made-up date or field', async () => {
    await assertFails(add('admin', 'new1', 'member', 'owner'));
    await assertFails(
      setDoc(memberRef(db('admin'), 'new1'), { ...member('new1', 'member', 'admin'), uid: 'new2' }),
    );
    await assertFails(
      setDoc(memberRef(db('admin'), 'new1'), {
        ...member('new1', 'member', 'admin'),
        joinedAt: new Date(0),
      }),
    );
    await assertFails(
      setDoc(memberRef(db('admin'), 'new1'), { ...member('new1', 'member', 'admin'), note: 'hi' }),
    );
  });
});

describe('members: join by invitation', () => {
  function accept(fs: Firestore, uid: string, email: string, roleId = 'member', take = true) {
    const batch = writeBatch(fs);
    batch.set(memberRef(fs, uid), member(uid, roleId, 'admin'));
    if (take) batch.delete(inviteRef(fs, email));
    return batch.commit();
  }

  it('lets the invited person join with the role they were invited to', async () => {
    await assertSucceeds(accept(db('newbie', 'New@Example.com'), 'newbie', 'new@example.com'));
  });

  it('refuses a different role, or keeping the invitation', async () => {
    await assertFails(
      accept(db('newbie', 'new@example.com'), 'newbie', 'new@example.com', 'admin'),
    );
    await assertFails(
      accept(db('newbie', 'new@example.com'), 'newbie', 'new@example.com', 'member', false),
    );
  });

  it('refuses an address that was not invited, or one not verified', async () => {
    await assertFails(accept(db('other', 'other@example.com'), 'other', 'new@example.com'));
    await assertFails(accept(db('newbie', 'new@example.com', false), 'newbie', 'new@example.com'));
  });

  it('refuses joining in someone else’s name', async () => {
    await assertFails(accept(db('newbie', 'new@example.com'), 'someone', 'new@example.com'));
  });
});

describe('members: change role', () => {
  const change = (by: string, uid: string, roleId: string) =>
    updateDoc(memberRef(db(by), uid), { role: roleId });

  it("lets admins change anyone's role but the owner's", async () => {
    await assertSucceeds(change('admin', 'member', 'roomManager'));
    await assertSucceeds(change('admin', 'manager', 'admin'));
    await assertFails(change('admin', 'owner', 'member'));
  });

  it('refuses making anyone the owner this way', async () => {
    await assertFails(change('admin', 'member', 'owner'));
    await assertFails(change('owner', 'member', 'owner'));
  });

  it('lets a custom role change roles only between ones no stronger than its own', async () => {
    await assertSucceeds(change('people', 'member', PEOPLE_ROLE));
    await assertFails(change('people', 'member', 'roomManager'));
    await assertFails(change('people', 'manager', 'member'));
    await assertFails(change('people', 'admin', 'member'));
  });

  it('refuses members without the right, and a role the organization lacks', async () => {
    await assertFails(change('member', 'member', 'admin'));
    await assertFails(change('admin', 'member', 'r-missing'));
  });

  it('refuses changing anything but the role', async () => {
    await assertFails(updateDoc(memberRef(db('admin'), 'member'), { addedBy: 'admin' }));
  });
});

describe('members: leave and remove', () => {
  it('lets a member leave', async () => {
    await assertSucceeds(deleteDoc(memberRef(db('member'), 'member')));
    await assertSucceeds(deleteDoc(memberRef(db('admin'), 'admin')));
  });

  it('keeps the owner in until they hand the organization on', async () => {
    await assertFails(deleteDoc(memberRef(db('owner'), 'owner')));
    await assertFails(deleteDoc(memberRef(db('admin'), 'owner')));
  });

  it('lets admins remove members, and a custom role only those no stronger than it', async () => {
    await assertSucceeds(deleteDoc(memberRef(db('admin'), 'manager')));
    await assertSucceeds(deleteDoc(memberRef(db('people'), 'member')));
    await assertFails(deleteDoc(memberRef(db('people'), 'admin')));
  });

  it('refuses members without the right', async () => {
    await assertFails(deleteDoc(memberRef(db('member'), 'manager')));
    await assertFails(deleteDoc(memberRef(db('stranger'), 'member')));
  });
});

describe('roles', () => {
  it('lets members read the custom roles, and no one outside', async () => {
    await assertSucceeds(getDoc(roleRef(db('member'), PEOPLE_ROLE)));
    await assertFails(getDoc(roleRef(db('stranger'), PEOPLE_ROLE)));
  });

  it('lets admins make, change and delete custom roles', async () => {
    await assertSucceeds(setDoc(roleRef(db('admin'), 'r-guests'), role('Guests', ['rooms.book'])));
    await assertSucceeds(updateDoc(roleRef(db('admin'), 'r-guests'), { name: 'Visitors' }));
    await assertSucceeds(deleteDoc(roleRef(db('admin'), 'r-guests')));
  });

  it('lets a custom role make roles only within its own permissions', async () => {
    await assertSucceeds(setDoc(roleRef(db('roles'), 'r-guests'), role('Guests', ['rooms.book'])));
    await assertFails(
      setDoc(roleRef(db('roles'), 'r-bosses'), role('Bosses', ['rooms.book', 'offices.manage'])),
    );
  });

  it('refuses changing or deleting a role stronger than your own', async () => {
    await assertFails(
      updateDoc(roleRef(db('roles'), PEOPLE_ROLE), { permissions: ['rooms.book'] }),
    );
    await assertFails(deleteDoc(roleRef(db('roles'), PEOPLE_ROLE)));
  });

  it('refuses members without the right', async () => {
    await assertFails(setDoc(roleRef(db('member'), 'r-guests'), role('Guests', ['rooms.book'])));
    await assertFails(deleteDoc(roleRef(db('people'), ROLES_ROLE)));
  });

  it('refuses a role with an unknown or repeated permission, a bad name or a bad id', async () => {
    await assertFails(setDoc(roleRef(db('admin'), 'r-x'), role('X', ['rockets.launch'])));
    await assertFails(setDoc(roleRef(db('admin'), 'r-x'), role('X', ['rooms.book', 'rooms.book'])));
    await assertFails(setDoc(roleRef(db('admin'), 'r-x'), role(' ', ['rooms.book'])));
    await assertFails(setDoc(roleRef(db('admin'), 'r-x'), role('x'.repeat(41), ['rooms.book'])));
    await assertFails(setDoc(roleRef(db('admin'), 'admin'), role('X', ['rooms.book'])));
    await assertFails(
      setDoc(roleRef(db('admin'), 'r-x'), { ...role('X', ['rooms.book']), builtIn: true }),
    );
  });

  it('gives a custom role its permissions, and a deleted one none', async () => {
    await assertSucceeds(
      setDoc(memberRef(db('people'), 'new1'), member('new1', 'member', 'people')),
    );
    await env.withSecurityRulesDisabled((context) =>
      deleteDoc(roleRef(context.firestore(), PEOPLE_ROLE)),
    );
    await assertFails(setDoc(memberRef(db('people'), 'new2'), member('new2', 'member', 'people')));
  });
});

describe('invites', () => {
  const invite = (by: string, email: string, roleId = 'member') =>
    setDoc(inviteRef(db(by), email), {
      email,
      role: roleId,
      invitedBy: by,
      createdAt: serverTimestamp(),
    });

  it('lets admins invite an address, by the address in lower case', async () => {
    await assertSucceeds(invite('admin', 'ada@example.com'));
    await assertFails(invite('admin', 'Ada@example.com'));
    await assertFails(invite('admin', 'not-an-address'));
  });

  it('holds an invitation to the same roles as adding someone', async () => {
    await assertSucceeds(invite('people', 'ada@example.com'));
    await assertFails(invite('people', 'bob@example.com', 'admin'));
    await assertFails(invite('admin', 'bob@example.com', 'owner'));
    await assertFails(invite('member', 'bob@example.com'));
  });

  it('refuses an invitation in someone else’s name', async () => {
    await assertFails(
      setDoc(inviteRef(db('admin'), 'ada@example.com'), {
        email: 'ada@example.com',
        role: 'member',
        invitedBy: 'owner',
        createdAt: serverTimestamp(),
      }),
    );
  });

  it('lets members see pending invitations, and the invited person find theirs', async () => {
    await assertSucceeds(getDoc(inviteRef(db('member'), 'new@example.com')));
    await assertFails(getDoc(inviteRef(db('stranger'), 'new@example.com')));
    await assertSucceeds(
      getDocs(
        query(
          collectionGroup(db('newbie', 'new@example.com'), 'invites'),
          where('email', '==', 'new@example.com'),
        ),
      ),
    );
    await assertFails(
      getDocs(
        query(
          collectionGroup(db('other', 'other@example.com'), 'invites'),
          where('email', '==', 'new@example.com'),
        ),
      ),
    );
  });

  it('lets admins withdraw an invitation, and the invited person turn it down', async () => {
    await assertSucceeds(deleteDoc(inviteRef(db('newbie', 'new@example.com'), 'new@example.com')));
    await env.withSecurityRulesDisabled((context) =>
      setDoc(inviteRef(context.firestore(), 'new@example.com'), {
        email: 'new@example.com',
        role: 'member',
        invitedBy: 'admin',
        createdAt: new Date(0),
      }),
    );
    await assertFails(deleteDoc(inviteRef(db('member'), 'new@example.com')));
    await assertSucceeds(deleteDoc(inviteRef(db('admin'), 'new@example.com')));
  });
});
