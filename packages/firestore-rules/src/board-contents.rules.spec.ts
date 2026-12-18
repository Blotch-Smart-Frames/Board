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
  collection,
  deleteDoc,
  deleteField,
  doc,
  increment,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { MAX_TASK_TITLE_LENGTH } from '@blotch/model';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
const LIST = `${BOARD}/lists/todo`;
const LABEL = `${BOARD}/labels/bug`;
const SPRINT = `${BOARD}/sprints/first`;

/** Longer than any title or name the rules take. */
const TOO_LONG_TITLE = 'x'.repeat(1001);

/** The longest title the app's forms and the MCP tools let a task have. */
const LONGEST_TASK_TITLE = 'x'.repeat(MAX_TASK_TITLE_LENGTH);
/** One character more than a task's title can have. */
const OVERLONG_TASK_TITLE = 'x'.repeat(MAX_TASK_TITLE_LENGTH + 1);

function db(uid: string | null): Firestore {
  return (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).firestore();
}

const ref = (uid: string | null, path: string) => doc(db(uid), path);

/** Writes a document as it is, past the rules. */
const seed = (path: string, data: Record<string, unknown>) =>
  env.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), path), data));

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
      description: '',
      order: 'a0',
      startDate: null,
      dueDate: null,
      calendarEventId: null,
      calendarSyncEnabled: false,
      archive: false,
      archivedAt: null,
      createdBy: 'owner',
      assignedTo: [],
      labelIds: ['bug'],
      color: null,
      attachments: [],
      commentCount: 1,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });
    await setDoc(doc(admin, LIST), { title: 'To Do', order: 'a0', createdAt: new Date(0) });
    await setDoc(doc(admin, LABEL), {
      name: 'Bug',
      color: '#EF4444',
      emoji: null,
      order: 'a0',
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });
    await setDoc(doc(admin, SPRINT), {
      name: 'Sprint 1',
      startDate: new Date(0),
      endDate: new Date(14 * 24 * 60 * 60_000),
      order: 'a0',
      createdAt: new Date(0),
      updatedAt: new Date(0),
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

describe('tasks: create', () => {
  // As BoardService.addTask writes it.
  const newTask = (createdBy: string) => ({
    listId: 'todo',
    title: 'Write the launch post',
    description: '',
    order: 'a1',
    startDate: null,
    dueDate: Timestamp.fromDate(new Date('2026-06-01')),
    calendarEventId: null,
    calendarSyncEnabled: false,
    archive: false,
    archivedAt: null,
    createdBy,
    assignedTo: [],
    labelIds: [],
    color: null,
    attachments: [],
    commentCount: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  const add = (uid: string | null, task: Record<string, unknown>) =>
    addDoc(collection(db(uid), BOARD, 'tasks'), task);

  it('lets each member add a task in their own name', async () => {
    await assertSucceeds(add('collaborator', newTask('collaborator')));
    await assertSucceeds(add('owner', newTask('owner')));
  });

  it("refuses a task in someone else's name, or in no one's", async () => {
    await assertFails(add('collaborator', newTask('owner')));
    const { createdBy: _createdBy, ...nameless } = newTask('collaborator');
    await assertFails(add('collaborator', nameless));
  });

  it('refuses anyone the board is not shared with', async () => {
    await assertFails(add('stranger', newTask('stranger')));
    await assertFails(add(null, newTask('stranger')));
  });

  it('leaves escalation to the functions, and refuses any other field the app never writes', async () => {
    await assertFails(add('collaborator', { ...newTask('collaborator'), escalation: 'none' }));
    await assertFails(add('collaborator', { ...newTask('collaborator'), pinned: true }));
  });

  it('takes a title and a description of any length the app or the MCP tools take', async () => {
    await assertSucceeds(
      add('collaborator', {
        ...newTask('collaborator'),
        title: LONGEST_TASK_TITLE,
        description: `<p>${'x'.repeat(99_993)}</p>`,
      }),
    );
  });

  it('refuses a title longer than the app takes, or blank, or a title or description that is not text', async () => {
    const task = newTask('collaborator');
    await assertFails(add('collaborator', { ...task, title: OVERLONG_TASK_TITLE }));
    await assertFails(add('collaborator', { ...task, title: '' }));
    await assertFails(add('collaborator', { ...task, title: '   ' }));
    await assertFails(add('collaborator', { ...task, title: 42 }));
    const { title: _title, ...untitled } = task;
    await assertFails(add('collaborator', untitled));
    await assertFails(add('collaborator', { ...task, description: 'x'.repeat(100_001) }));
    await assertFails(add('collaborator', { ...task, description: ['x'] }));
  });

  it('counts a title as the app does, so an emoji is two characters', async () => {
    // The app's forms count String.length, UTF-16 code units, and the rules'
    // size() counts the same.
    const emoji = '😀'.repeat(MAX_TASK_TITLE_LENGTH / 2);
    expect(emoji.length).toBe(MAX_TASK_TITLE_LENGTH);
    await assertSucceeds(add('collaborator', { ...newTask('collaborator'), title: emoji }));
    await assertFails(add('collaborator', { ...newTask('collaborator'), title: `${emoji}x` }));
    // An emoji made of several, such as a person at a laptop, counts each of them.
    const coder = '👩‍💻';
    expect(coder.length).toBe(5);
    const coders = coder.repeat(14);
    expect(coders.length).toBe(MAX_TASK_TITLE_LENGTH);
    await assertSucceeds(add('collaborator', { ...newTask('collaborator'), title: coders }));
    await assertFails(add('collaborator', { ...newTask('collaborator'), title: `${coders}!` }));
  });
});

describe('tasks: update', () => {
  const update = (uid: string | null, changes: Record<string, unknown>) =>
    updateDoc(ref(uid, TASK), changes);
  const at = (date: string) => Timestamp.fromDate(new Date(date));

  it('lets a member make each change the app makes', async () => {
    const changes: Record<string, unknown>[] = [
      // BoardService.updateTask, from the task's dialog, the timeline and calendar sync.
      { title: 'Launch day', updatedAt: serverTimestamp() },
      { description: '<p>Ship it</p>', updatedAt: serverTimestamp() },
      { startDate: at('2026-06-01'), dueDate: at('2026-06-05'), updatedAt: serverTimestamp() },
      { startDate: null, dueDate: null, updatedAt: serverTimestamp() },
      { calendarSyncEnabled: true, updatedAt: serverTimestamp() },
      { calendarEventId: 'event-1', updatedAt: serverTimestamp() },
      { calendarEventId: null, calendarSyncEnabled: false, updatedAt: serverTimestamp() },
      { assignedTo: ['owner', 'collaborator'], updatedAt: serverTimestamp() },
      { labelIds: ['bug', 'feature'], updatedAt: serverTimestamp() },
      { color: '#3B82F6', updatedAt: serverTimestamp() },
      { color: null, updatedAt: serverTimestamp() },
      {
        attachments: [
          {
            id: 'a1',
            fileName: 'plan.pdf',
            fileSize: 1024,
            fileType: 'application/pdf',
            storagePath: 'boards/roadmap/tasks/launch/plan.pdf',
            downloadUrl: 'https://example.com/plan.pdf',
            uploadedAt: 0,
          },
        ],
        updatedAt: serverTimestamp(),
      },
      // BoardService.moveTask, within a list, across lists, and into and out of an archive.
      { listId: 'todo', order: 'a5', updatedAt: serverTimestamp() },
      {
        listId: 'done',
        order: 'a0',
        archive: true,
        archivedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
      {
        listId: 'todo',
        order: 'a1',
        archive: false,
        archivedAt: null,
        updatedAt: serverTimestamp(),
      },
    ];
    for (const uid of ['collaborator', 'owner']) {
      for (const change of changes) {
        await assertSucceeds(update(uid, change));
      }
    }
  });

  it('lets a member count comments as they are posted and deleted', async () => {
    const firestore = db('collaborator');
    const post = writeBatch(firestore);
    post.set(doc(collection(firestore, TASK, 'comments')), {
      text: 'On it',
      authorId: 'collaborator',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    post.update(doc(firestore, TASK), { commentCount: increment(1) });
    await assertSucceeds(post.commit());

    const remove = writeBatch(firestore);
    remove.delete(doc(firestore, COMMENT));
    remove.update(doc(firestore, TASK), { commentCount: increment(-1) });
    await assertSucceeds(remove.commit());
  });

  it('never lets anyone change who made the task, or when', async () => {
    await assertFails(update('collaborator', { createdBy: 'collaborator' }));
    await assertFails(update('owner', { createdBy: 'collaborator', title: 'Mine now' }));
    await assertFails(update('collaborator', { createdBy: deleteField() }));
    await assertFails(update('collaborator', { createdAt: new Date() }));
    await assertFails(
      setDoc(ref('collaborator', TASK), {
        listId: 'todo',
        title: 'Launch',
        createdBy: 'collaborator',
        createdAt: new Date(0),
      }),
    );
  });

  it("leaves a task's escalation to the functions", async () => {
    await assertFails(update('collaborator', { escalation: 'level-3' }));
    await assertFails(update('owner', { escalation: 'none', updatedAt: serverTimestamp() }));

    await seed(TASK, {
      listId: 'todo',
      title: 'Overdue',
      createdBy: 'owner',
      escalation: 'level-2',
    });
    await assertFails(update('owner', { escalation: deleteField() }));
    // A task the functions have escalated can still be worked on.
    await assertSucceeds(
      update('collaborator', { title: 'Nearly done', updatedAt: serverTimestamp() }),
    );
  });

  it('refuses a field the app never writes', async () => {
    await assertFails(update('collaborator', { pinned: true }));
  });

  it('refuses a title longer than the app takes, or blank, or a title or description that is not text', async () => {
    await assertFails(update('collaborator', { title: OVERLONG_TASK_TITLE }));
    await assertFails(update('collaborator', { title: '' }));
    await assertFails(update('collaborator', { title: '   ' }));
    await assertFails(update('collaborator', { title: 42 }));
    await assertFails(update('collaborator', { title: deleteField() }));
    await assertFails(update('collaborator', { description: 'x'.repeat(100_001) }));
    await assertFails(update('collaborator', { description: null }));
    await assertSucceeds(update('collaborator', { title: LONGEST_TASK_TITLE }));
  });

  it('checks a title only when a write changes it', async () => {
    // A title from before the limit, which writes that leave it alone keep,
    // even one that sends it again unchanged.
    const before = 'x'.repeat(200);
    await seed(TASK, { listId: 'todo', title: before, order: 'a0', createdBy: 'owner' });
    await assertSucceeds(
      update('collaborator', { listId: 'done', order: 'a1', updatedAt: serverTimestamp() }),
    );
    await assertSucceeds(
      update('collaborator', {
        title: before,
        description: '<p>Notes</p>',
        updatedAt: serverTimestamp(),
      }),
    );
    // Changing it has to bring it within the limit.
    await assertFails(update('collaborator', { title: 'x'.repeat(199) }));
    await assertSucceeds(update('collaborator', { title: LONGEST_TASK_TITLE }));
  });

  it('refuses anyone the board is not shared with', async () => {
    await assertFails(update('stranger', { title: 'Mine now' }));
    await assertFails(update(null, { title: 'Mine now' }));
  });
});

describe('tasks and lists: delete', () => {
  it('lets a member delete a task', async () => {
    await assertFails(deleteDoc(ref('stranger', TASK)));
    await assertSucceeds(deleteDoc(ref('collaborator', TASK)));
  });

  it('lets a member delete a list with its tasks in one batch, as the app does', async () => {
    const batchFor = (uid: string) => {
      const firestore = db(uid);
      const batch = writeBatch(firestore);
      batch.delete(doc(firestore, TASK));
      batch.delete(doc(firestore, LIST));
      return batch.commit();
    };
    await assertFails(batchFor('stranger'));
    await assertSucceeds(batchFor('collaborator'));
  });
});

describe('lists', () => {
  // As BoardService.addList writes it.
  const newList = (title: string) => ({ title, order: 'a1', createdAt: serverTimestamp() });
  const add = (uid: string | null, list: Record<string, unknown>) =>
    addDoc(collection(db(uid), BOARD, 'lists'), list);

  it('lets a member add a list', async () => {
    await assertSucceeds(add('collaborator', newList('New list')));
    await assertSucceeds(add('owner', newList('x'.repeat(1000))));
  });

  it('refuses a list with a field the app never writes, or a title that is not text or far too long', async () => {
    await assertFails(add('collaborator', { ...newList('Review'), createdBy: 'collaborator' }));
    await assertFails(add('collaborator', newList(TOO_LONG_TITLE)));
    await assertFails(add('collaborator', { order: 'a1', createdAt: serverTimestamp() }));
    await assertFails(add('collaborator', { ...newList('Review'), title: 42 }));
    await assertFails(add('stranger', newList('Planted')));
  });

  it('lets a member rename and reorder a list', async () => {
    await assertSucceeds(updateDoc(ref('collaborator', LIST), { title: 'Backlog' }));
    await assertSucceeds(updateDoc(ref('owner', LIST), { order: 'b0' }));
  });

  it('refuses any other change, or a title that is not text or far too long', async () => {
    await assertFails(updateDoc(ref('collaborator', LIST), { createdAt: new Date() }));
    await assertFails(updateDoc(ref('collaborator', LIST), { wipLimit: 3 }));
    await assertFails(updateDoc(ref('collaborator', LIST), { title: TOO_LONG_TITLE }));
    await assertFails(updateDoc(ref('collaborator', LIST), { title: deleteField() }));
    await assertFails(updateDoc(ref('stranger', LIST), { title: 'Mine' }));
  });

  it('checks a title only when a write changes it', async () => {
    await seed(LIST, { title: TOO_LONG_TITLE, order: 'a0', createdAt: new Date(0) });
    await assertSucceeds(updateDoc(ref('collaborator', LIST), { order: 'b0' }));
  });
});

describe('labels', () => {
  // As LabelService.createLabel and initializeDefaultLabels write them.
  const newLabel = (name: string, emoji: string | null) => ({
    name,
    color: '#EF4444',
    emoji,
    order: 'a1',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  const add = (uid: string | null, label: Record<string, unknown>) =>
    addDoc(collection(db(uid), BOARD, 'labels'), label);

  it("lets a member add labels, and a new board's defaults in one batch", async () => {
    await assertSucceeds(add('collaborator', newLabel('Blocked', null)));
    const firestore = db('owner');
    const batch = writeBatch(firestore);
    for (const [name, emoji] of [
      ['Hot', '🔥'],
      ['Urgent', '⚡'],
      ['Family', '👨‍👩‍👧‍👦'],
    ]) {
      batch.set(doc(collection(firestore, BOARD, 'labels')), newLabel(name!, emoji!));
    }
    await assertSucceeds(batch.commit());
  });

  it('refuses a label with a field the app never writes, or a name or emoji that is not text or far too long', async () => {
    await assertFails(add('collaborator', { ...newLabel('Bug', null), createdBy: 'collaborator' }));
    await assertFails(add('collaborator', newLabel(TOO_LONG_TITLE, null)));
    await assertFails(add('collaborator', { ...newLabel('Bug', null), name: 42 }));
    await assertFails(add('collaborator', newLabel('Bug', 'x'.repeat(65))));
    await assertFails(add('collaborator', { ...newLabel('Bug', null), emoji: 1 }));
    await assertFails(add('stranger', newLabel('Planted', null)));
  });

  it('lets a member edit a label, and take its emoji off', async () => {
    // As LabelService.updateLabel writes the label dialog's fields.
    await assertSucceeds(
      updateDoc(ref('collaborator', LABEL), {
        name: 'Defect',
        color: '#F97316',
        emoji: '🐛',
        updatedAt: serverTimestamp(),
      }),
    );
    await assertSucceeds(
      updateDoc(ref('owner', LABEL), {
        name: 'Defect',
        color: '#F97316',
        emoji: null,
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('refuses any other change, or a name or emoji that is not text or far too long', async () => {
    await assertFails(updateDoc(ref('collaborator', LABEL), { order: 'b0' }));
    await assertFails(updateDoc(ref('collaborator', LABEL), { createdAt: new Date() }));
    await assertFails(updateDoc(ref('collaborator', LABEL), { name: TOO_LONG_TITLE }));
    await assertFails(updateDoc(ref('collaborator', LABEL), { name: deleteField() }));
    await assertFails(updateDoc(ref('collaborator', LABEL), { emoji: 'x'.repeat(65) }));
    await assertFails(updateDoc(ref('stranger', LABEL), { name: 'Mine' }));
  });

  it('lets a member delete a label, taking it off its tasks in the same batch', async () => {
    const batchFor = (uid: string) => {
      const firestore = db(uid);
      const batch = writeBatch(firestore);
      batch.update(doc(firestore, TASK), { labelIds: [], updatedAt: serverTimestamp() });
      batch.delete(doc(firestore, LABEL));
      return batch.commit();
    };
    await assertFails(batchFor('stranger'));
    await assertSucceeds(batchFor('collaborator'));
  });
});

describe('sprints', () => {
  // As SprintService.createSprint writes it.
  const newSprint = (name: string) => ({
    name,
    startDate: Timestamp.fromDate(new Date('2026-06-01')),
    endDate: Timestamp.fromDate(new Date('2026-06-14')),
    order: 'a1',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  const add = (uid: string | null, sprint: Record<string, unknown>) =>
    addDoc(collection(db(uid), BOARD, 'sprints'), sprint);

  it('lets a member add a sprint', async () => {
    await assertSucceeds(add('collaborator', newSprint('Sprint 2')));
  });

  it('refuses a sprint with a field the app never writes, or a name that is not text or far too long', async () => {
    await assertFails(add('collaborator', { ...newSprint('Sprint 2'), goal: 'Ship' }));
    await assertFails(add('collaborator', newSprint(TOO_LONG_TITLE)));
    await assertFails(add('collaborator', { ...newSprint('Sprint 2'), name: 2 }));
    await assertFails(add('stranger', newSprint('Planted')));
  });

  it('lets a member edit a sprint, all at once or a field at a time', async () => {
    // As SprintService.updateSprint writes the sprint dialog's fields.
    await assertSucceeds(
      updateDoc(ref('collaborator', SPRINT), {
        name: 'Sprint 1: launch',
        startDate: Timestamp.fromDate(new Date('2026-06-02')),
        endDate: Timestamp.fromDate(new Date('2026-06-15')),
        updatedAt: serverTimestamp(),
      }),
    );
    await assertSucceeds(
      updateDoc(ref('owner', SPRINT), { name: 'Sprint one', updatedAt: serverTimestamp() }),
    );
  });

  it('refuses any other change, or a name that is not text or far too long', async () => {
    await assertFails(updateDoc(ref('collaborator', SPRINT), { order: 'b0' }));
    await assertFails(updateDoc(ref('collaborator', SPRINT), { createdAt: new Date() }));
    await assertFails(updateDoc(ref('collaborator', SPRINT), { name: TOO_LONG_TITLE }));
    await assertFails(updateDoc(ref('collaborator', SPRINT), { name: deleteField() }));
    await assertFails(updateDoc(ref('stranger', SPRINT), { name: 'Mine' }));
  });

  it('lets a member delete a sprint', async () => {
    await assertFails(deleteDoc(ref('stranger', SPRINT)));
    await assertSucceeds(deleteDoc(ref('collaborator', SPRINT)));
  });
});
