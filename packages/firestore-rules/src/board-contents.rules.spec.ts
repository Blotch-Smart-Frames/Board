import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  deleteField,
  doc,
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

const BOARD = 'boards/roadmap';
const TASK = `${BOARD}/tasks/launch`;
const COMMENT = `${TASK}/comments/from-the-collaborator`;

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
