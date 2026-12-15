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
  serverTimestamp,
  setDoc,
  updateDoc,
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

const BOARD = 'boards/roadmap';
const TASK = `${BOARD}/tasks/launch`;
const COMMENT = `${TASK}/comments/from-the-collaborator`;
const HISTORY = `${TASK}/history/renamed`;

function db(uid: string | null): Firestore {
  return (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).firestore();
}

const ref = (uid: string | null, path: string) => doc(db(uid), path);

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const admin = context.firestore();
    await setDoc(doc(admin, BOARD), {
      title: 'Roadmap',
      ownerId: 'owner',
      collaborators: ['collaborator'],
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });
    await setDoc(doc(admin, TASK), {
      listId: 'todo',
      title: 'Launch',
      createdBy: 'owner',
      commentCount: 1,
    });
    await setDoc(doc(admin, COMMENT), {
      text: 'First draft',
      authorId: 'collaborator',
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });
    await setDoc(doc(admin, HISTORY), {
      action: 'field_changed',
      field: 'title',
      userId: 'owner',
      metadata: { oldValue: 'Draft', newValue: 'Launch' },
      createdAt: new Date(0),
    });
  });
});

describe('comments: edit', () => {
  // As BoardService.updateComment writes it.
  const edit = (text: string) => ({ text, updatedAt: serverTimestamp() });

  it("lets a comment's author change its text", async () => {
    await assertSucceeds(updateDoc(ref('collaborator', COMMENT), edit('Second draft')));
  });

  it("refuses anyone else editing someone's comment, the board's owner included", async () => {
    await assertFails(updateDoc(ref('owner', COMMENT), edit('Rewritten')));
    await assertFails(updateDoc(ref('stranger', COMMENT), edit('Rewritten')));
  });

  it('never lets the author hand the comment to someone else', async () => {
    await assertFails(updateDoc(ref('collaborator', COMMENT), { authorId: 'owner' }));
    await assertFails(
      updateDoc(ref('collaborator', COMMENT), { ...edit('Said by the owner'), authorId: 'owner' }),
    );
    await assertFails(updateDoc(ref('collaborator', COMMENT), { authorId: deleteField() }));
    await assertFails(
      setDoc(ref('collaborator', COMMENT), {
        text: 'Said by the owner',
        authorId: 'owner',
        createdAt: new Date(0),
        updatedAt: new Date(),
      }),
    );
  });

  it('refuses changing when the comment was written, or a field the app never writes', async () => {
    await assertFails(
      updateDoc(ref('collaborator', COMMENT), { ...edit('Backdated'), createdAt: new Date() }),
    );
    await assertFails(updateDoc(ref('collaborator', COMMENT), { authorName: 'The owner' }));
  });

  it('keeps the text a string', async () => {
    await assertFails(updateDoc(ref('collaborator', COMMENT), { text: deleteField() }));
    await assertFails(updateDoc(ref('collaborator', COMMENT), { text: 42 }));
  });
});

describe('task history', () => {
  /** Adds entries in one batch, as BoardService.addTaskHistory does. */
  const record = (uid: string, ...entries: Record<string, unknown>[]) => {
    const firestore = db(uid);
    const batch = writeBatch(firestore);
    for (const entry of entries) {
      batch.set(doc(collection(firestore, TASK, 'history')), entry);
    }
    return batch.commit();
  };
  const labelAdded = (userId: string) => ({
    action: 'label_added',
    userId,
    metadata: { labelName: 'Bug', labelColor: '#EF4444' },
    createdAt: serverTimestamp(),
  });
  const renamed = (userId: string) => ({
    action: 'field_changed',
    field: 'title',
    userId,
    metadata: { oldValue: 'Launch', newValue: 'Launch day' },
    createdAt: serverTimestamp(),
  });

  it('lets each member record what they did, as the app does', async () => {
    await assertSucceeds(
      record('collaborator', labelAdded('collaborator'), renamed('collaborator')),
    );
    await assertSucceeds(
      record('owner', { action: 'moved', userId: 'owner', createdAt: serverTimestamp() }),
    );
  });

  it("refuses an entry in someone else's name, or in no one's", async () => {
    await assertFails(record('collaborator', labelAdded('owner')));
    await assertFails(record('collaborator', renamed('collaborator'), renamed('owner')));
    const { userId: _userId, ...nameless } = labelAdded('collaborator');
    await assertFails(record('collaborator', nameless));
  });

  it('refuses an entry dated by the client rather than the server', async () => {
    await assertFails(
      record('collaborator', { ...labelAdded('collaborator'), createdAt: new Date() }),
    );
    await assertFails(
      record('collaborator', { ...labelAdded('collaborator'), createdAt: new Date(0) }),
    );
  });

  it('refuses a field the app never writes', async () => {
    await assertFails(
      record('collaborator', { ...labelAdded('collaborator'), boardId: 'roadmap' }),
    );
  });

  it('refuses anyone the board is not shared with', async () => {
    await assertFails(record('stranger', labelAdded('stranger')));
  });

  it('never lets a client change or remove an entry, the board owner included', async () => {
    for (const uid of ['owner', 'collaborator']) {
      await assertFails(updateDoc(ref(uid, HISTORY), { userId: uid }));
      await assertFails(updateDoc(ref(uid, HISTORY), { metadata: { newValue: 'Something else' } }));
      await assertFails(setDoc(ref(uid, HISTORY), renamed(uid)));
      await assertFails(deleteDoc(ref(uid, HISTORY)));
    }
  });
});
