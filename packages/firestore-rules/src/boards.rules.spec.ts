import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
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

const BOARD_ID = 'roadmap';

const board = {
  title: 'Roadmap',
  ownerId: 'owner',
  collaborators: ['collaborator', 'other'],
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

function db(uid: string | null): Firestore {
  return (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).firestore();
}

const boardRef = (uid: string | null, id = BOARD_ID) => doc(db(uid), 'boards', id);

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), 'boards', BOARD_ID), board);
  });
});

describe('boards: create', () => {
  // As BoardService.createBoard writes it.
  const newBoard = (ownerId: string) => ({
    title: 'Ideas',
    ownerId,
    collaborators: [],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  it('lets a signed-in user create a board they own', async () => {
    await assertSucceeds(addDoc(collection(db('alice'), 'boards'), newBoard('alice')));
  });

  it('refuses signed-out users', async () => {
    await assertFails(addDoc(collection(db(null), 'boards'), newBoard('alice')));
  });

  it('refuses a board owned by someone else', async () => {
    await assertFails(addDoc(collection(db('alice'), 'boards'), newBoard('bob')));
  });

  it('refuses a title that is not text, or far too long', async () => {
    const boards = collection(db('alice'), 'boards');
    await assertSucceeds(addDoc(boards, { ...newBoard('alice'), title: 'x'.repeat(1000) }));
    await assertFails(addDoc(boards, { ...newBoard('alice'), title: 'x'.repeat(1001) }));
    await assertFails(addDoc(boards, { ...newBoard('alice'), title: 42 }));
    const { title: _title, ...untitled } = newBoard('alice');
    await assertFails(addDoc(boards, untitled));
  });

  it('refuses a board that starts out shared with anyone', async () => {
    await assertFails(
      addDoc(collection(db('alice'), 'boards'), { ...newBoard('alice'), collaborators: ['bob'] }),
    );
    await assertFails(
      addDoc(collection(db('alice'), 'boards'), { title: 'Ideas', ownerId: 'alice' }),
    );
  });
});

describe('boards: read', () => {
  it('lets the owner and collaborators read the board', async () => {
    await assertSucceeds(getDoc(boardRef('owner')));
    await assertSucceeds(getDoc(boardRef('collaborator')));
  });

  it('hides the board from everyone else', async () => {
    await assertFails(getDoc(boardRef('stranger')));
    await assertFails(getDoc(boardRef(null)));
  });
});

describe('boards: update', () => {
  it('lets the owner and collaborators change what the app lets them', async () => {
    for (const uid of ['owner', 'collaborator']) {
      await assertSucceeds(
        updateDoc(boardRef(uid), { title: `Renamed by ${uid}`, updatedAt: serverTimestamp() }),
      );
      await assertSucceeds(
        updateDoc(boardRef(uid), { backgroundImageUrl: 'https://example.com/a.png' }),
      );
      await assertSucceeds(updateDoc(boardRef(uid), { backgroundImageUrl: deleteField() }));
      await assertSucceeds(updateDoc(boardRef(uid), { archivalListIds: ['done'] }));
      await assertSucceeds(updateDoc(boardRef(uid), { sprintConfig: { durationDays: 7 } }));
    }
  });

  it('lets the owner and collaborators share the board and take people off it', async () => {
    await assertSucceeds(updateDoc(boardRef('collaborator'), { collaborators: arrayUnion('new') }));
    await assertSucceeds(updateDoc(boardRef('owner'), { collaborators: arrayUnion('another') }));
    await assertSucceeds(
      updateDoc(boardRef('collaborator'), {
        collaborators: arrayRemove('other'),
        updatedAt: serverTimestamp(),
      }),
    );
    await assertSucceeds(updateDoc(boardRef('owner'), { collaborators: arrayRemove('new') }));
  });

  it('lets a collaborator leave the board', async () => {
    await assertSucceeds(
      updateDoc(boardRef('collaborator'), {
        collaborators: arrayRemove('collaborator'),
        updatedAt: serverTimestamp(),
      }),
    );
    await assertFails(getDoc(boardRef('collaborator')));
  });

  it('never lets anyone change who owns the board', async () => {
    await assertFails(updateDoc(boardRef('collaborator'), { ownerId: 'collaborator' }));
    await assertFails(
      updateDoc(boardRef('collaborator'), { ownerId: 'collaborator', title: 'Mine now' }),
    );
    await assertFails(updateDoc(boardRef('owner'), { ownerId: 'collaborator' }));
    await assertFails(updateDoc(boardRef('owner'), { ownerId: deleteField() }));
    await assertFails(
      setDoc(boardRef('collaborator'), { ...board, ownerId: 'collaborator', title: 'Mine now' }),
    );
  });

  it('refuses changing when the board was made, or a field the app never writes', async () => {
    await assertFails(updateDoc(boardRef('owner'), { createdAt: new Date() }));
    await assertFails(updateDoc(boardRef('collaborator'), { admins: ['collaborator'] }));
  });

  it('refuses a title that is not text, or far too long', async () => {
    await assertSucceeds(updateDoc(boardRef('collaborator'), { title: 'x'.repeat(1000) }));
    await assertFails(updateDoc(boardRef('collaborator'), { title: 'x'.repeat(1001) }));
    await assertFails(updateDoc(boardRef('owner'), { title: 42 }));
    await assertFails(updateDoc(boardRef('owner'), { title: deleteField() }));
  });

  it('checks the title only when a write changes it', async () => {
    // A title over the limit, which writes that leave it alone keep.
    await env.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'boards', BOARD_ID), { title: 'x'.repeat(1001) });
    });
    await assertSucceeds(updateDoc(boardRef('owner'), { collaborators: arrayUnion('new') }));
  });

  it("keeps the collaborators a list, so a member can't lock everyone else out", async () => {
    await assertFails(updateDoc(boardRef('collaborator'), { collaborators: 'collaborator' }));
    await assertFails(updateDoc(boardRef('collaborator'), { collaborators: deleteField() }));
  });

  it('refuses strangers and signed-out users', async () => {
    await assertFails(updateDoc(boardRef('stranger'), { title: 'Mine now' }));
    await assertFails(updateDoc(boardRef('stranger'), { collaborators: arrayUnion('stranger') }));
    await assertFails(updateDoc(boardRef(null), { title: 'Mine now' }));
  });

  it('refuses a collaborator once they are taken off the board', async () => {
    await assertSucceeds(updateDoc(boardRef('owner'), { collaborators: arrayRemove('other') }));
    await assertFails(updateDoc(boardRef('other'), { title: 'Still here?' }));
    await assertFails(updateDoc(boardRef('other'), { collaborators: arrayUnion('other') }));
  });
});

describe('boards: delete', () => {
  it('lets only the owner delete the board', async () => {
    await assertFails(deleteDoc(boardRef('collaborator')));
    await assertFails(deleteDoc(boardRef('stranger')));
    await assertSucceeds(deleteDoc(boardRef('owner')));
  });
});
