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
  deleteField,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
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
        calendarSyncToken: 'next-token',
        lastSyncAt: Timestamp.now(),
      }),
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
