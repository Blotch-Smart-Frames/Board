import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
  type TokenOptions,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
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

/** What Google sign-in puts in Alice's ID token. */
const ALICE_TOKEN: TokenOptions = { email: 'alice@example.com', email_verified: true };

const aliceProfile = {
  email: 'alice@example.com',
  displayName: 'Alice',
  photoURL: null,
  updatedAt: new Date(0),
};

function db(uid: string | null, token: TokenOptions = ALICE_TOKEN): Firestore {
  return (uid ? env.authenticatedContext(uid, token) : env.unauthenticatedContext()).firestore();
}

/** Alice's profile, as `uid` signed in with `token` reaches it. */
const profileRef = (uid: string | null, token?: TokenOptions) =>
  doc(db(uid, token), 'users', 'alice');

/** The profile as UserService.syncUserProfile writes it on every sign-in. */
const synced = (email: string) => ({
  email,
  displayName: 'Alice Adams',
  photoURL: 'https://example.com/alice.png',
  updatedAt: serverTimestamp(),
});

beforeEach(async () => {
  await env.clearFirestore();
});

describe('users: read', () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'users', 'alice'), aliceProfile);
    });
  });

  it('lets anyone signed in look a person up, and nobody signed out', async () => {
    await assertSucceeds(getDoc(profileRef('bob', { email: 'bob@example.com' })));
    await assertFails(getDoc(profileRef(null)));
  });

  it("refuses listing or searching profiles, which would hand out everyone's address", async () => {
    const bob = db('bob', { email: 'bob@example.com', email_verified: true });
    const users = collection(bob, 'users');
    await assertFails(getDocs(users));
    await assertFails(getDocs(query(users, where('email', '==', 'alice@example.com'))));
    await assertFails(getDocs(query(users, limit(1))));
    // Not even the person's own profile, by a query.
    await assertFails(
      getDocs(query(collection(db('alice'), 'users'), where('email', '==', 'alice@example.com'))),
    );
    await assertSucceeds(getDoc(doc(bob, 'users', 'alice')));
  });
});

describe('users: first sign-in', () => {
  it('lets a person create their profile with the address they signed in with', async () => {
    await assertSucceeds(setDoc(profileRef('alice'), synced('alice@example.com'), { merge: true }));
  });

  it('keeps the address in lower case, as people are looked up by it', async () => {
    const token = { email: 'Alice@Example.com', email_verified: true };
    await assertFails(setDoc(profileRef('alice', token), synced('Alice@Example.com')));
    await assertSucceeds(setDoc(profileRef('alice', token), synced('alice@example.com')));
  });

  it("refuses someone else's address", async () => {
    await assertFails(setDoc(profileRef('alice'), synced('colleague@example.com')));
  });

  it('refuses a profile without the address, or with one that was never verified', async () => {
    await assertFails(setDoc(profileRef('alice'), { displayName: 'Alice' }));
    await assertFails(setDoc(profileRef('alice'), synced('')));
    await assertFails(
      setDoc(
        profileRef('alice', { email: 'alice@example.com', email_verified: false }),
        synced('alice@example.com'),
      ),
    );
    await assertFails(
      setDoc(profileRef('alice', { email: 'alice@example.com' }), synced('alice@example.com')),
    );
    await assertFails(setDoc(profileRef('alice', {}), synced('')));
  });

  it('refuses a field the sign-in sync never writes', async () => {
    await assertFails(setDoc(profileRef('alice'), { ...synced('alice@example.com'), bio: 'Hi' }));
    await assertFails(
      setDoc(profileRef('alice'), {
        ...synced('alice@example.com'),
        calendarSyncToken: 'token',
      }),
    );
    await assertSucceeds(setDoc(profileRef('alice'), synced('alice@example.com')));
  });

  it("refuses creating someone else's profile", async () => {
    const bob = { email: 'bob@example.com', email_verified: true };
    await assertFails(setDoc(profileRef('bob', bob), synced('alice@example.com')));
    await assertFails(setDoc(profileRef('bob', bob), synced('bob@example.com')));
  });
});

describe('users: update', () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'users', 'alice'), aliceProfile);
    });
  });

  it('lets a person sync their profile on each sign-in', async () => {
    await assertSucceeds(setDoc(profileRef('alice'), synced('alice@example.com'), { merge: true }));
  });

  it('lets a person change the rest of their profile, leaving the address alone', async () => {
    await assertSucceeds(updateDoc(profileRef('alice'), { displayName: 'Ally' }));
    await assertSucceeds(
      updateDoc(profileRef('alice'), {
        photoURL: 'https://example.com/ally.png',
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('refuses a field the sign-in sync never writes, since everyone signed in can read it', async () => {
    await assertFails(updateDoc(profileRef('alice'), { phone: '+15550100123' }));
    await assertFails(
      setDoc(profileRef('alice'), { ...synced('alice@example.com'), bio: 'Hi' }, { merge: true }),
    );
  });

  it('moves the address to the one a person signs in with now', async () => {
    const token = { email: 'alice@new.example.com', email_verified: true };
    await assertSucceeds(
      setDoc(profileRef('alice', token), synced('alice@new.example.com'), { merge: true }),
    );
  });

  it("refuses someone else's address, or none", async () => {
    await assertFails(updateDoc(profileRef('alice'), { email: 'colleague@example.com' }));
    await assertFails(
      setDoc(profileRef('alice'), synced('colleague@example.com'), { merge: true }),
    );
    await assertFails(updateDoc(profileRef('alice'), { email: deleteField() }));
  });

  it('refuses an address that was never verified', async () => {
    const token = { email: 'alice@new.example.com', email_verified: false };
    await assertFails(updateDoc(profileRef('alice', token), { email: 'alice@new.example.com' }));
  });

  it("refuses changes to someone else's profile", async () => {
    const bob = { email: 'bob@example.com', email_verified: true };
    await assertFails(updateDoc(profileRef('bob', bob), { displayName: 'Impostor' }));
    await assertFails(updateDoc(profileRef('bob', bob), { email: 'bob@example.com' }));
  });
});

describe('users: preferences', () => {
  const preferencesRef = (uid: string) =>
    doc(db(uid), 'users', 'alice', 'preferences', 'boardOrder');

  it("keeps a person's preferences to themselves", async () => {
    await assertSucceeds(setDoc(preferencesRef('alice'), { boardIds: ['a', 'b'] }));
    await assertSucceeds(getDoc(preferencesRef('alice')));
    await assertFails(getDoc(preferencesRef('bob')));
    await assertFails(setDoc(preferencesRef('bob'), { boardIds: [] }));
  });
});

describe('users: escalation settings', () => {
  const contacts = [{ name: 'Their manager', number: '+15550100123', escalation: 'level-1' }];
  const settingsRef = (uid: string | null, token?: TokenOptions) =>
    doc(db(uid, token), 'users', 'alice', 'private', 'escalation');

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'users', 'alice'), aliceProfile);
      await setDoc(doc(context.firestore(), 'users', 'alice', 'private', 'escalation'), {
        contacts,
      });
    });
  });

  it('lets only the person read the contacts they are escalated to', async () => {
    const bob = { email: 'bob@example.com', email_verified: true };
    await assertSucceeds(getDoc(settingsRef('alice')));
    await assertFails(getDoc(settingsRef('bob', bob)));
    await assertFails(getDoc(settingsRef(null)));
    await assertFails(getDocs(collection(db('bob', bob), 'users', 'alice', 'private')));
  });

  it('keeps every client from writing them, the person included', async () => {
    await assertFails(setDoc(settingsRef('alice'), { contacts: [] }));
    await assertFails(updateDoc(settingsRef('alice'), { contacts: [] }));
    await assertFails(deleteDoc(settingsRef('alice')));
    await assertFails(
      setDoc(settingsRef('bob', { email: 'bob@example.com', email_verified: true }), {
        contacts: [],
      }),
    );
  });

  it('never puts the contacts on the profile, which everyone signed in can read', async () => {
    await assertFails(updateDoc(profileRef('alice'), { escalationContacts: contacts }));
    await env.withSecurityRulesDisabled(async (context) => {
      await deleteDoc(doc(context.firestore(), 'users', 'alice'));
    });
    await assertFails(
      setDoc(profileRef('alice'), {
        ...synced('alice@example.com'),
        escalationContacts: contacts,
      }),
    );
    await assertSucceeds(setDoc(profileRef('alice'), synced('alice@example.com')));
  });

  it('lets a profile that still has the contacts be synced, or drop them', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'users', 'alice'), {
        escalationContacts: contacts,
      });
    });
    await assertSucceeds(setDoc(profileRef('alice'), synced('alice@example.com'), { merge: true }));
    await assertFails(updateDoc(profileRef('alice'), { escalationContacts: [] }));
    await assertSucceeds(updateDoc(profileRef('alice'), { escalationContacts: deleteField() }));
  });
});

describe('users: calendar sync', () => {
  const BOB = { email: 'bob@example.com', email_verified: true };
  const checkpointRef = (uid: string | null, token?: TokenOptions, docId = 'calendarSync') =>
    doc(db(uid, token), 'users', 'alice', 'private', docId);
  // As SyncService writes it once a sync finishes.
  const checkpoint = (token: string) => ({ calendarSyncToken: token, lastSyncAt: Timestamp.now() });

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'users', 'alice'), aliceProfile);
    });
  });

  it('lets only the person keep where their calendar sync left off', async () => {
    await assertSucceeds(setDoc(checkpointRef('alice'), checkpoint('first-token')));
    await assertSucceeds(setDoc(checkpointRef('alice'), checkpoint('next-token')));
    await assertSucceeds(getDoc(checkpointRef('alice')));

    await assertFails(getDoc(checkpointRef('bob', BOB)));
    await assertFails(setDoc(checkpointRef('bob', BOB), checkpoint('planted')));
    await assertFails(getDoc(checkpointRef(null)));
    await assertFails(setDoc(checkpointRef(null), checkpoint('planted')));
  });

  it('refuses any other field there, or any other private document', async () => {
    await assertFails(setDoc(checkpointRef('alice'), { ...checkpoint('token'), contacts: [] }));
    await assertFails(setDoc(checkpointRef('alice', ALICE_TOKEN, 'notes'), checkpoint('token')));
  });

  it('never puts the sync token on the profile, which everyone signed in can read', async () => {
    await assertFails(updateDoc(profileRef('alice'), checkpoint('next-token')));
    await assertFails(updateDoc(profileRef('alice'), { lastSyncAt: Timestamp.now() }));
  });

  it('lets a profile that still holds the token be synced, and moved across in one batch', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'users', 'alice'), checkpoint('old-token'));
    });
    await assertSucceeds(setDoc(profileRef('alice'), synced('alice@example.com'), { merge: true }));
    await assertFails(updateDoc(profileRef('alice'), { calendarSyncToken: 'other-token' }));

    // As SyncService moves it.
    const firestore = db('alice');
    const batch = writeBatch(firestore);
    batch.set(doc(firestore, 'users', 'alice', 'private', 'calendarSync'), checkpoint('old-token'));
    batch.update(doc(firestore, 'users', 'alice'), {
      calendarSyncToken: deleteField(),
      lastSyncAt: deleteField(),
    });
    await assertSucceeds(batch.commit());
  });
});
