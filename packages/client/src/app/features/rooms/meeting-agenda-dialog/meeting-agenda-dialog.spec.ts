import { signal } from '@angular/core';
import { render, screen, waitFor, within } from '@testing-library/angular';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import type { Booking, BookingAgenda, List, Task } from '../../../shared/types/board';
import { UserBoardsStore } from '../../boards/data/user-boards.store';
import { MeetingAgendaDialog } from './meeting-agenda-dialog';

// The dialog reads the chosen board's lists and open tasks with onSnapshot;
// the callbacks are kept by path so tests can answer them.
const answer = new Map<string, (snapshot: unknown) => void>();
vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  query: vi.fn((ref: { path: string }) => ref),
  orderBy: vi.fn(),
  where: vi.fn(),
  onSnapshot: vi.fn((ref: { path: string }, next: (snapshot: unknown) => void) => {
    answer.set(ref.path, next);
    return vi.fn();
  }),
}));

const BOARDS = [
  { id: 'board1', title: 'Product' },
  { id: 'board2', title: 'Marketing' },
];

function emit<T extends { id: string }>(path: string, docs: T[]): void {
  answer.get(path)!({ docs: docs.map(({ id, ...data }) => ({ id, data: () => data })) });
}

const list = (id: string, title: string, order: string) => ({ id, title, order }) as List;
const task = (id: string, title: string, listId: string, order: string) =>
  ({ id, title, listId, order }) as Task;

function emitBoard1(
  tasks: Task[] = [
    task('t1', 'Roadmap', 'todo', 'b'),
    task('t2', 'Hiring', 'todo', 'a'),
    task('t3', 'Launch', 'doing', 'a'),
  ],
) {
  emit('boards/board1/lists', [
    list('doing', 'Doing', 'a1'),
    list('todo', 'To do', 'a0'),
    list('done', 'Done', 'a2'),
  ]);
  emit('boards/board1/tasks', tasks);
}

const booking = (agenda: BookingAgenda | null = null) => ({ id: 'b1', agenda }) as Booking;

async function setUp(saveHandler = vi.fn().mockResolvedValue('b1')) {
  answer.clear();
  const view = await render(MeetingAgendaDialog, {
    inputs: { saveHandler },
    providers: [
      { provide: FIRESTORE_DB, useValue: {} },
      { provide: UserBoardsStore, useValue: { boards: signal(BOARDS) } },
    ],
  });
  const open = async (target: Booking, privacy: 'full' | 'organizer' = 'full') => {
    view.fixture.componentInstance.open(target, privacy);
    return screen.findByRole('dialog');
  };
  return { ...view, open, saveHandler };
}

const labels = (group: HTMLElement) =>
  within(group)
    .getAllByRole('checkbox')
    .map((box) => box.closest('label')?.textContent?.trim());

/** Opens `select` and picks its option named `name`. */
async function pick(user: UserEvent, select: HTMLElement, name: string): Promise<void> {
  await user.click(select);
  await user.click(await screen.findByRole('option', { name }));
}

describe('MeetingAgendaDialog', () => {
  it('builds a new agenda from tasks on a board', async () => {
    const user = userEvent.setup();
    const { open, saveHandler } = await setUp();
    const dialog = await open(booking());

    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(within(dialog).queryByRole('button', { name: 'Remove agenda' })).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText('Board')).toHaveTextContent('Choose a board');
    await pick(user, within(dialog).getByLabelText('Board'), 'Product');
    expect(within(dialog).queryByRole('checkbox', { name: 'Hiring' })).not.toBeInTheDocument();
    emitBoard1();

    const todo = await within(dialog).findByRole('group', { name: 'To do' });
    expect(labels(todo)).toEqual(['Hiring', 'Roadmap']);
    expect(labels(within(dialog).getByRole('group', { name: 'Doing' }))).toEqual(['Launch']);
    expect(within(dialog).queryByRole('group', { name: 'Done' })).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/won't show the agenda/)).not.toBeInTheDocument();

    await user.click(within(todo).getByRole('checkbox', { name: 'Roadmap' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Launch' }));
    expect(within(dialog).getByText('Tasks (2 of 10)')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('checkbox', { name: /door displays/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(saveHandler).toHaveBeenCalledWith('b1', {
      boardId: 'board1',
      taskIds: ['t1', 't3'],
      showOnDisplay: true,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps tasks that are no longer open, and can take the agenda off', async () => {
    const user = userEvent.setup();
    const { open, saveHandler } = await setUp();
    const dialog = await open(
      booking({
        boardId: 'board1',
        items: [
          { taskId: 't1', title: 'Roadmap' },
          { taskId: 'gone', title: 'Old plan' },
        ],
        showOnDisplay: true,
      }),
      'organizer',
    );
    emitBoard1();

    const gone = await within(dialog).findByRole('group', { name: 'No longer open' });
    expect(within(gone).getByRole('checkbox', { name: 'Old plan' })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Roadmap' })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: /door displays/ })).toBeChecked();
    expect(within(dialog).getByText(/won't show the agenda either/)).toBeInTheDocument();

    await user.click(within(gone).getByRole('checkbox', { name: 'Old plan' }));
    expect(within(gone).getByRole('checkbox', { name: 'Old plan' })).not.toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Remove agenda' }));
    expect(saveHandler).toHaveBeenCalledWith('b1', null);
  });

  it('starts again when another board is picked', async () => {
    const user = userEvent.setup();
    const { open, saveHandler } = await setUp();
    const dialog = await open(
      booking({
        boardId: 'board1',
        items: [{ taskId: 't1', title: 'Roadmap' }],
        showOnDisplay: false,
      }),
    );

    expect(within(dialog).getByLabelText('Board')).toHaveTextContent('Product');
    await pick(user, within(dialog).getByLabelText('Board'), 'Marketing');
    emit('boards/board2/lists', []);
    emit('boards/board2/tasks', []);
    expect(await within(dialog).findByText('This board has no open tasks.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(saveHandler).toHaveBeenCalledWith('b1', {
      boardId: 'board2',
      taskIds: [],
      showOnDisplay: false,
    });

    await open(booking());
    await pick(user, screen.getByLabelText('Board'), 'Product');
    await pick(user, screen.getByLabelText('Board'), 'Choose a board');
    expect(screen.getByLabelText('Board')).toHaveTextContent('Choose a board');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('stops at ten tasks', async () => {
    const user = userEvent.setup();
    const { open } = await setUp();
    const tasks = Array.from({ length: 11 }, (_, index) =>
      task(`t${index}`, `Task ${index}`, 'todo', `a${index}`),
    );
    const dialog = await open(
      booking({
        boardId: 'board1',
        items: tasks.slice(0, 10).map(({ id, title }) => ({ taskId: id, title })),
        showOnDisplay: false,
      }),
    );
    emitBoard1(tasks);

    expect(await within(dialog).findByRole('checkbox', { name: 'Task 10' })).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Task 0' }));
    expect(within(dialog).getByRole('checkbox', { name: 'Task 10' })).toBeEnabled();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows why a save was refused', async () => {
    const user = userEvent.setup();
    const saveHandler = vi.fn().mockRejectedValue({
      code: 'functions/not-found',
      message: "Board not found, or you're not one of its members.",
    });
    const { open } = await setUp(saveHandler);
    const dialog = await open(booking({ boardId: 'board1', items: [], showOnDisplay: false }));

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      "Board not found, or you're not one of its members.",
    );
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it("doesn't let a save from before it was reopened close it or show its error", async () => {
    const user = userEvent.setup();
    const pending: { resolve: () => void; reject: (reason: unknown) => void }[] = [];
    const saveHandler = vi.fn(
      () => new Promise<void>((resolve, reject) => pending.push({ resolve, reject })),
    );
    const { open } = await setUp(saveHandler);
    const agenda = { boardId: 'board1', items: [], showOnDisplay: false };

    let dialog = await open(booking(agenda));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    dialog = await open(booking(agenda));
    await user.click(within(dialog).getByRole('button', { name: 'Remove agenda' }));
    await open(booking(agenda));
    pending[0]!.resolve();
    pending[1]!.reject({ code: 'functions/not-found', message: 'Booking not found.' });

    await waitFor(() => expect(saveHandler).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });
});
