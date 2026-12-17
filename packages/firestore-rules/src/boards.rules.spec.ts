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
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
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
const ORG_BOARD_ID = 'launch';
const ORG = 'acme';
/** A custom role that works on boards, but can't make them or add anyone from outside. */
const INSIDERS = 'r-insiders';

// A board from before organizations, as the migration hasn't reached yet.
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

// A board in Acme. Its owner, its collaborator and a teammate are in Acme as
// members; the guest isn't, and was shared the board from outside.
const orgBoard = {
  title: 'Launch',
  ownerId: 'owner',
  collaborators: ['collaborator', 'guest'],
  orgId: ORG,
  visibility: 'private',
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

const acmeMembers: Record<string, string> = {
  owner: 'member',
  collaborator: 'member',
  teammate: 'member',
  alice: 'member',
  insider: INSIDERS,
};

const boardRef = (uid: string | null, id = BOARD_ID) => doc(db(uid), 'boards', id);
const orgBoardRef = (uid: string | null) => boardRef(uid, ORG_BOARD_ID);

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const fs = context.firestore();
    await setDoc(doc(fs, 'boards', BOARD_ID), board);
    await setDoc(doc(fs, 'boards', ORG_BOARD_ID), orgBoard);
    await setDoc(doc(fs, 'organizations', ORG), { name: 'Acme', ownerId: 'founder' });
    for (const [uid, role] of Object.entries(acmeMembers)) {
      await setDoc(doc(fs, 'organizations', ORG, 'members', uid), { uid, role });
    }
    await setDoc(doc(fs, 'organizations', ORG, 'roles', INSIDERS), {
      name: 'Insiders',
      permissions: ['rooms.book'],
    });
  });
});

/** Opens the board to everyone in Acme. */
const openToAcme = () =>
  env.withSecurityRulesDisabled(async (context) => {
    await updateDoc(doc(context.firestore(), 'boards', ORG_BOARD_ID), {
      visibility: 'organization',
    });
  });

describe('boards: create', () => {
  // As BoardService.createBoard writes it.
  const newBoard = (ownerId: string, orgId = ORG) => ({
    title: 'Ideas',
    ownerId,
    collaborators: [],
    orgId,
    visibility: 'private',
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
    await assertFails(
      addDoc(collection(db('alice'), 'boards'), {
        ...newBoard('alice'),
        visibility: 'organization',
      }),
    );
  });

  it('makes boards only in an organization whose role lets the maker', async () => {
    const boards = (uid: string) => collection(db(uid), 'boards');
    await assertFails(addDoc(boards('bob'), newBoard('bob')));
    await assertFails(addDoc(boards('alice'), newBoard('alice', 'elsewhere')));
    await assertFails(addDoc(boards('insider'), newBoard('insider')));
    const { orgId: _orgId, ...inNoOrganization } = newBoard('alice');
    await assertFails(addDoc(boards('alice'), inNoOrganization));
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

describe('boards in an organization', () => {
  describe('opening them', () => {
    it('keeps a private board to its owner and the people it is shared with', async () => {
      await assertSucceeds(getDoc(orgBoardRef('owner')));
      await assertSucceeds(getDoc(orgBoardRef('collaborator')));
      await assertSucceeds(getDoc(orgBoardRef('guest')));
      await assertFails(getDoc(orgBoardRef('teammate')));
    });

    it('opens a board to everyone in its organization, and no one outside', async () => {
      await openToAcme();
      await assertSucceeds(getDoc(orgBoardRef('teammate')));
      await assertSucceeds(getDoc(orgBoardRef('insider')));
      await assertFails(getDoc(orgBoardRef('stranger')));
    });

    it("lists the organization's open boards for its members", async () => {
      await openToAcme();
      const open = (uid: string) =>
        getDocs(
          query(
            collection(db(uid), 'boards'),
            where('orgId', '==', ORG),
            where('visibility', '==', 'organization'),
          ),
        );
      await assertSucceeds(open('teammate'));
      await assertFails(open('stranger'));
    });

    it('lets the whole organization work on an open board', async () => {
      const lists = (uid: string) => collection(db(uid), 'boards', ORG_BOARD_ID, 'lists');
      const list = { title: 'To do', order: 'a0', createdAt: serverTimestamp() };
      await assertFails(addDoc(lists('teammate'), list));
      await openToAcme();
      await assertSucceeds(addDoc(lists('teammate'), list));
      await assertSucceeds(getDocs(lists('teammate')));
      await assertFails(addDoc(lists('stranger'), list));
    });

    it("doesn't let the organization change an open board's settings", async () => {
      await openToAcme();
      await assertFails(updateDoc(orgBoardRef('teammate'), { title: 'Mine now' }));
      await assertFails(updateDoc(orgBoardRef('teammate'), { visibility: 'private' }));
      await assertFails(
        updateDoc(orgBoardRef('teammate'), { collaborators: arrayUnion('teammate') }),
      );
    });
  });

  describe('opening them to the organization', () => {
    it('lets the owner and the people it is shared with open it, and close it again', async () => {
      await assertSucceeds(updateDoc(orgBoardRef('collaborator'), { visibility: 'organization' }));
      await assertSucceeds(updateDoc(orgBoardRef('owner'), { visibility: 'private' }));
    });

    it('refuses any other visibility, or opening a board in no organization', async () => {
      await assertFails(updateDoc(orgBoardRef('owner'), { visibility: 'public' }));
      await assertFails(updateDoc(orgBoardRef('owner'), { visibility: deleteField() }));
      await assertFails(updateDoc(boardRef('owner'), { visibility: 'organization' }));
      await assertSucceeds(updateDoc(boardRef('owner'), { visibility: 'private' }));
    });

    it('never moves a board to another organization', async () => {
      await assertFails(updateDoc(orgBoardRef('owner'), { orgId: 'elsewhere' }));
      await assertFails(updateDoc(orgBoardRef('owner'), { orgId: deleteField() }));
      await assertFails(updateDoc(boardRef('owner'), { orgId: ORG }));
    });
  });

  describe('sharing them', () => {
    it('shares with someone in the organization', async () => {
      await assertSucceeds(
        updateDoc(orgBoardRef('owner'), { collaborators: arrayUnion('teammate') }),
      );
    });

    it('shares with someone from outside only for a role that may add them', async () => {
      await assertSucceeds(updateDoc(orgBoardRef('owner'), { collaborators: arrayUnion('bob') }));

      await env.withSecurityRulesDisabled(async (context) => {
        await updateDoc(doc(context.firestore(), 'boards', ORG_BOARD_ID), {
          collaborators: arrayUnion('insider'),
        });
      });
      await assertSucceeds(
        updateDoc(orgBoardRef('insider'), { collaborators: arrayUnion('teammate') }),
      );
      await assertFails(updateDoc(orgBoardRef('insider'), { collaborators: arrayUnion('carol') }));
    });

    it('lets a guest from outside share only with people in the organization', async () => {
      await assertSucceeds(
        updateDoc(orgBoardRef('guest'), { collaborators: arrayUnion('teammate') }),
      );
      await assertFails(updateDoc(orgBoardRef('guest'), { collaborators: arrayUnion('carol') }));
    });

    it('adds people one at a time', async () => {
      await assertFails(
        updateDoc(orgBoardRef('owner'), { collaborators: arrayUnion('teammate', 'alice') }),
      );
    });

    it('takes anyone off it, guests included', async () => {
      await assertSucceeds(
        updateDoc(orgBoardRef('owner'), { collaborators: arrayRemove('guest') }),
      );
      await assertSucceeds(
        updateDoc(orgBoardRef('collaborator'), { collaborators: arrayRemove('collaborator') }),
      );
    });
  });
});
