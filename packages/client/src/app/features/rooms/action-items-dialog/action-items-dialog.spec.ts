import { signal } from '@angular/core';
import { render, screen, waitFor, within } from '@testing-library/angular';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import type { Booking, List, MeetingActionItem } from '../../../shared/types/board';
import { UserBoardsStore } from '../../boards/data/user-boards.store';
import { ActionItemsDialog } from './action-items-dialog';

// The dialog reads the chosen board's lists with onSnapshot; the callbacks are
// kept by path so tests can answer them.
const answer = new Map<string, (snapshot: unknown) => void>();
vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  query: vi.fn((ref: { path: string }) => ref),
  orderBy: vi.fn(),
  onSnapshot: vi.fn((ref: { path: string }, next: (snapshot: unknown) => void) => {
    answer.set(ref.path, next);
    return vi.fn();
  }),
}));

const BOARDS = [
  { id: 'board1', title: 'Product', archivalListIds: ['archive'] },
  { id: 'board2', title: 'Marketing' },
];

const list = (id: string, title: string, order: string) => ({ id, title, order }) as List;

function emitLists(boardId: string, lists: List[]): void {
  answer.get(`boards/${boardId}/lists`)!({
    docs: lists.map(({ id, ...data }) => ({ id, data: () => data })),
  });
}

const BOARD1_LISTS = [
  list('doing', 'Doing', 'a2'),
  list('archive', 'Archive', 'a0'),
  list('todo', 'To do', 'a1'),
];

/** Opens `select` and picks its option named `name`. */
async function pick(user: UserEvent, select: HTMLElement, name: string): Promise<void> {
  await user.click(select);
  await user.click(await screen.findByRole('option', { name }));
}

const booking = (fields: Partial<Booking> = {}) =>
  ({ id: 'b1', agenda: null, ...fields }) as Booking;
const items = (count: number): MeetingActionItem[] =>
  Array.from({ length: count }, (_, index) => ({
    boardId: 'board1',
    taskId: `t${index}`,
    title: 'Done',
  }));

async function setUp(saveHandler = vi.fn().mockResolvedValue('b1')) {
  answer.clear();
  const view = await render(ActionItemsDialog, {
    inputs: { saveHandler },
    providers: [
      { provide: FIRESTORE_DB, useValue: {} },
      { provide: UserBoardsStore, useValue: { boards: signal(BOARDS) } },
    ],
  });
  const open = async (target: Booking) => {
    view.fixture.componentInstance.open(target);
    return screen.findByRole('dialog');
  };
  return { ...view, open, saveHandler };
}

describe('ActionItemsDialog', () => {
  it("adds one task per line to the agenda's board, in its first open list", async () => {
    const user = userEvent.setup();
    const { open, saveHandler } = await setUp();
    const dialog = await open(
      booking({ agenda: { boardId: 'board1', items: [], showOnDisplay: false } }),
    );

    expect(within(dialog).getByLabelText('Board')).toHaveTextContent('Product');
    expect(within(dialog).queryByLabelText('List')).not.toBeInTheDocument();
    emitLists('board1', BOARD1_LISTS);
    const listSelect = await within(dialog).findByLabelText('List');
    expect(listSelect).toHaveTextContent('To do');
    await user.click(listSelect);
    expect(
      (await screen.findAllByRole('option')).map((option) => option.textContent?.trim()),
    ).toEqual(['Archive', 'To do', 'Doing']);
    await user.keyboard('{Escape}');
    expect(within(dialog).getByRole('button', { name: 'Add tasks' })).toBeDisabled();

    await user.type(within(dialog).getByLabelText('Action items'), 'Send the notes');
    expect(within(dialog).getByRole('button', { name: 'Add task' })).toBeEnabled();
    await user.type(within(dialog).getByLabelText('Action items'), '{Enter}{Enter}  Book a venue ');
    await pick(user, listSelect, 'Doing');
    await user.click(within(dialog).getByRole('button', { name: 'Add tasks' }));

    expect(saveHandler).toHaveBeenCalledWith('b1', {
      boardId: 'board1',
      list: 'doing',
      titles: ['Send the notes', 'Book a venue'],
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('asks for a board when the meeting has no agenda, and needs a list', async () => {
    const user = userEvent.setup();
    const { open } = await setUp();
    const dialog = await open(booking());

    expect(within(dialog).getByLabelText('Board')).toHaveTextContent('Choose a board');
    await user.type(within(dialog).getByLabelText('Action items'), 'Send the notes');
    expect(within(dialog).getByRole('button', { name: 'Add task' })).toBeDisabled();

    await pick(user, within(dialog).getByLabelText('Board'), 'Marketing');
    emitLists('board2', []);
    expect(await within(dialog).findByText('This board has no lists yet.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Add task' })).toBeDisabled();

    // Every list is an archive: the tasks go to the first one, archived.
    emitLists('board2', [list('old', 'Old', 'a0')]);
    expect(await within(dialog).findByLabelText('List')).toHaveTextContent('Old');
    await pick(user, within(dialog).getByLabelText('Board'), 'Choose a board');
    expect(within(dialog).queryByLabelText('List')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it("keeps the list picked while the board's lists change, until it goes", async () => {
    const user = userEvent.setup();
    const { open, saveHandler } = await setUp();
    const dialog = await open(
      booking({ agenda: { boardId: 'board1', items: [], showOnDisplay: false } }),
    );
    emitLists('board1', BOARD1_LISTS);
    await pick(user, await within(dialog).findByLabelText('List'), 'Doing');

    // Someone renames, moves and adds lists while the dialog is open.
    emitLists('board1', [
      list('todo', 'Next up', 'a1'),
      list('review', 'Review', 'a2'),
      list('doing', 'In progress', 'a3'),
    ]);
    await waitFor(() =>
      expect(within(dialog).getByLabelText('List')).toHaveTextContent('In progress'),
    );

    // The picked list is deleted: back to the first one that isn't an archive.
    emitLists('board1', [list('review', 'Review', 'a2'), list('todo', 'Next up', 'a1')]);
    await waitFor(() => expect(within(dialog).getByLabelText('List')).toHaveTextContent('Next up'));
    await user.type(within(dialog).getByLabelText('Action items'), 'Send the notes');
    await user.click(within(dialog).getByRole('button', { name: 'Add task' }));
    expect(saveHandler).toHaveBeenCalledWith('b1', {
      boardId: 'board1',
      list: 'todo',
      titles: ['Send the notes'],
    });
  });

  it('keeps a meeting to thirty action items', async () => {
    const user = userEvent.setup();
    const { open } = await setUp();
    const dialog = await open(
      booking({
        agenda: { boardId: 'board1', items: [], showOnDisplay: false },
        actionItems: items(29),
      }),
    );
    emitLists('board1', BOARD1_LISTS);

    await user.type(within(dialog).getByLabelText('Action items'), 'One');
    expect(within(dialog).getByRole('button', { name: 'Add task' })).toBeEnabled();
    await user.type(within(dialog).getByLabelText('Action items'), '{Enter}Two');
    expect(
      within(dialog).getByText('A meeting can have at most 30 action items.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Add tasks' })).toBeDisabled();
  });

  it("keeps each action item to a task title's 70 characters", async () => {
    const user = userEvent.setup();
    const { open } = await setUp();
    const dialog = await open(
      booking({ agenda: { boardId: 'board1', items: [], showOnDisplay: false } }),
    );
    emitLists('board1', BOARD1_LISTS);
    const message = "Keep each action item to 70 characters: it becomes a task's title.";

    await user.click(within(dialog).getByLabelText('Action items'));
    // Each line is trimmed, as it's sent.
    await user.paste(`Send the notes\n  ${'x'.repeat(70)}`);
    expect(within(dialog).queryByText(message)).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Add tasks' })).toBeEnabled();

    await user.paste('x');
    expect(within(dialog).getByText(message)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Add tasks' })).toBeDisabled();
  });

  it('shows why the tasks were refused', async () => {
    const user = userEvent.setup();
    const saveHandler = vi.fn().mockRejectedValue({
      code: 'functions/failed-precondition',
      message: 'The list "To do" is full (max 20 active tasks).',
    });
    const { open } = await setUp(saveHandler);
    const dialog = await open(
      booking({ agenda: { boardId: 'board1', items: [], showOnDisplay: false } }),
    );
    emitLists('board1', BOARD1_LISTS);

    await user.type(within(dialog).getByLabelText('Action items'), 'Send the notes');
    await user.click(within(dialog).getByRole('button', { name: 'Add task' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'The list "To do" is full (max 20 active tasks).',
    );
    expect(within(dialog).getByRole('button', { name: 'Add task' })).toBeEnabled();
  });

  it("doesn't send the items again, or let an earlier save close or fail it, once reopened", async () => {
    const user = userEvent.setup();
    const pending: { resolve: () => void; reject: (reason: unknown) => void }[] = [];
    const saveHandler = vi.fn(
      () => new Promise<void>((resolve, reject) => pending.push({ resolve, reject })),
    );
    const { open } = await setUp(saveHandler);
    const target = booking({ agenda: { boardId: 'board1', items: [], showOnDisplay: false } });
    const submit = (dialog: HTMLElement) =>
      dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;

    let dialog = await open(target);
    emitLists('board1', BOARD1_LISTS);
    await user.type(await within(dialog).findByLabelText('Action items'), 'Send the notes');
    await user.click(within(dialog).getByRole('button', { name: 'Add task' }));

    // Closed and opened again while the first save is on its way.
    dialog = await open(target);
    await user.type(await within(dialog).findByLabelText('Action items'), 'Send the notes');
    expect(submit(dialog)).toBeDisabled();
    await user.click(submit(dialog));
    expect(saveHandler).toHaveBeenCalledTimes(1);

    pending[0]!.resolve();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Add task' })).toBeEnabled(),
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Add task' }));
    dialog = await open(target);
    pending[1]!.reject({ code: 'functions/not-found', message: 'Booking not found.' });
    // The spinner gives way to the label once the earlier save has settled.
    expect(await within(dialog).findByRole('button', { name: 'Add tasks' })).toBe(submit(dialog));
    expect(saveHandler).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
