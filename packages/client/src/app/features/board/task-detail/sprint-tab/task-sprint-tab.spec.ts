import { signal } from '@angular/core';
import type { Timestamp } from 'firebase/firestore';
import { render, screen, waitFor } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { toast } from '@spartan-ng/brain/sonner';
import { TaskSprintTab } from './task-sprint-tab';
import { BoardStore } from '../../data/board.store';
import { AuthStore } from '../../../../core/auth/auth.store';
import { CalendarAccessError } from '../../../../core/auth/auth.service';
import { SprintService } from '../../../../core/services/sprint.service';
import type { Board, Sprint, Task } from '../../../../shared/types/board';

vi.mock('@spartan-ng/brain/sonner', () => ({
  toast: { error: vi.fn() },
}));

// jsdom shims — the calendar range component uses the overlay/keymanager APIs
// that touch these globals on open.
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= function scrollIntoViewPolyfill(): void {};

function ts(date: Date): Timestamp {
  return { toDate: () => date } as Timestamp;
}

function fakeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    listId: 'list-1',
    title: 'Existing task',
    order: 'a0',
    calendarSyncEnabled: false,
    archive: false,
    archivedAt: null,
    createdBy: 'u1',
    createdAt: ts(new Date(2026, 0, 1)),
    updatedAt: ts(new Date(2026, 0, 1)),
    ...overrides,
  };
}

function setup(
  task: Task,
  sprints: Sprint[] = [],
  board: Board | null = null,
  { calendarAccess = true }: { calendarAccess?: boolean } = {},
) {
  const store = {
    boardId: signal('board-1'),
    sprints: signal<Sprint[]>(sprints),
    board: signal<Board | null>(board),
    updateTask: vi.fn().mockResolvedValue(undefined),
  };
  const authStore = {
    hasCalendarAccess: vi.fn(() => calendarAccess),
    requestCalendarAccess: vi.fn().mockResolvedValue(undefined),
  };
  return {
    store,
    authStore,
    providers: [
      { provide: BoardStore, useValue: store },
      { provide: AuthStore, useValue: authStore },
      { provide: SprintService, useValue: {} },
    ],
  };
}

describe('TaskSprintTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not offer a Clear button when neither date is set', async () => {
    const { providers } = setup(fakeTask());
    await render(TaskSprintTab, { providers, inputs: { task: fakeTask(), boardId: 'board-1' } });

    expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument();
  });

  it('shows the Clear button when start or due date is set, and clears both on click', async () => {
    const user = userEvent.setup();
    const task = fakeTask({
      startDate: ts(new Date(2026, 0, 1)),
      dueDate: ts(new Date(2026, 0, 5)),
    });
    const { store, providers } = setup(task);
    await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

    await user.click(screen.getByRole('button', { name: 'Clear' }));

    expect(store.updateTask).toHaveBeenCalledWith('t1', { startDate: null, dueDate: null });
  });

  it('disables calendar sync and shows a hint when no due date is set', async () => {
    const task = fakeTask();
    const { providers } = setup(task);
    await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

    expect(screen.getByLabelText('Sync with Google Calendar')).toBeDisabled();
    expect(screen.getByText('Set a due date to enable calendar sync')).toBeInTheDocument();
  });

  it('enables calendar sync once a due date is present and reflects the current value', async () => {
    const task = fakeTask({
      dueDate: ts(new Date(2026, 1, 1)),
      calendarSyncEnabled: true,
    });
    const { providers } = setup(task);
    await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

    const toggle = screen.getByLabelText('Sync with Google Calendar');
    expect(toggle).not.toBeDisabled();
    expect(toggle).toBeChecked();
  });

  it('persists a toggle change through the store', async () => {
    const user = userEvent.setup();
    const task = fakeTask({ dueDate: ts(new Date(2026, 1, 1)), calendarSyncEnabled: false });
    const { store, authStore, providers } = setup(task);
    await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

    await user.click(screen.getByLabelText('Sync with Google Calendar'));

    expect(authStore.requestCalendarAccess).not.toHaveBeenCalled();
    expect(store.updateTask).toHaveBeenCalledWith('t1', { calendarSyncEnabled: true });
  });

  describe('calendar access', () => {
    const due = { dueDate: ts(new Date(2026, 1, 1)) };

    it('asks Google for calendar access when sync is turned on without it, then turns sync on', async () => {
      const user = userEvent.setup();
      const task = fakeTask({ ...due, calendarSyncEnabled: false });
      const { store, authStore, providers } = setup(task, [], null, { calendarAccess: false });
      await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

      await user.click(screen.getByLabelText('Sync with Google Calendar'));

      expect(authStore.requestCalendarAccess).toHaveBeenCalledTimes(1);
      expect(store.updateTask).toHaveBeenCalledWith('t1', { calendarSyncEnabled: true });
      expect(authStore.requestCalendarAccess.mock.invocationCallOrder[0]).toBeLessThan(
        store.updateTask.mock.invocationCallOrder[0],
      );
    });

    it('turns the switch back off, quietly, when the Google window is closed', async () => {
      const user = userEvent.setup();
      const task = fakeTask({ ...due, calendarSyncEnabled: false });
      const { store, authStore, providers } = setup(task, [], null, { calendarAccess: false });
      authStore.requestCalendarAccess.mockRejectedValue(new CalendarAccessError('cancelled'));
      await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

      const toggle = screen.getByLabelText('Sync with Google Calendar');
      await user.click(toggle);

      await waitFor(() => expect(toggle).not.toBeChecked());
      expect(store.updateTask).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it.each([
      ['blocked', "Your browser blocked Google's window. Allow pop-ups for Board, then try again."],
      [
        'scopes',
        'Board needs to see and edit your calendar events to sync this task. Try again, and leave that box checked.',
      ],
      [
        'account',
        'Choose the Google account you signed in to Board with. Its calendar is the one Board syncs with.',
      ],
      ['error', "Couldn't connect to Google Calendar. Please try again."],
    ] as const)(
      "says why when access isn't given (%s), and turns the switch back off",
      async (reason, message) => {
        const user = userEvent.setup();
        const task = fakeTask({ ...due, calendarSyncEnabled: false });
        const { store, authStore, providers } = setup(task, [], null, { calendarAccess: false });
        authStore.requestCalendarAccess.mockRejectedValue(new CalendarAccessError(reason));
        await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

        const toggle = screen.getByLabelText('Sync with Google Calendar');
        await user.click(toggle);

        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
        expect(toggle).not.toBeChecked();
        expect(store.updateTask).not.toHaveBeenCalled();
      },
    );

    it("says it couldn't connect when the request fails some other way", async () => {
      const user = userEvent.setup();
      const task = fakeTask({ ...due, calendarSyncEnabled: false });
      const { store, authStore, providers } = setup(task, [], null, { calendarAccess: false });
      authStore.requestCalendarAccess.mockRejectedValue(new Error('boom'));
      await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

      await user.click(screen.getByLabelText('Sync with Google Calendar'));

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          "Couldn't connect to Google Calendar. Please try again.",
        ),
      );
      expect(store.updateTask).not.toHaveBeenCalled();
    });

    it("doesn't take another change while Google's window is open", async () => {
      const user = userEvent.setup();
      const task = fakeTask({ ...due, calendarSyncEnabled: false });
      const { store, authStore, providers } = setup(task, [], null, { calendarAccess: false });
      let grant!: () => void;
      authStore.requestCalendarAccess.mockReturnValue(
        new Promise<void>((resolve) => (grant = resolve)),
      );
      await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

      const toggle = screen.getByLabelText('Sync with Google Calendar');
      await user.click(toggle);

      await waitFor(() => expect(toggle).toBeDisabled());
      await user.click(toggle);
      expect(store.updateTask).not.toHaveBeenCalled();

      grant();

      await waitFor(() => expect(toggle).not.toBeDisabled());
      expect(toggle).toBeChecked();
      expect(store.updateTask).toHaveBeenCalledTimes(1);
      expect(store.updateTask).toHaveBeenCalledWith('t1', { calendarSyncEnabled: true });
    });

    it('shows the task as it is now when access is refused, if it changed meanwhile', async () => {
      const user = userEvent.setup();
      const task = fakeTask({ ...due, calendarSyncEnabled: false });
      const { store, authStore, providers } = setup(task, [], null, { calendarAccess: false });
      let refuse!: (error: unknown) => void;
      authStore.requestCalendarAccess.mockReturnValue(
        new Promise<void>((_, reject) => (refuse = reject)),
      );
      const view = await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

      const toggle = screen.getByLabelText('Sync with Google Calendar');
      await user.click(toggle);
      // A teammate turns sync on for the task while Google's window is open.
      view.fixture.componentRef.setInput('task', { ...task, calendarSyncEnabled: true });
      refuse(new CalendarAccessError('cancelled'));

      await waitFor(() => expect(toggle).not.toBeDisabled());
      expect(toggle).toBeChecked();
      expect(store.updateTask).not.toHaveBeenCalled();
    });

    it('asks for access before turning sync off, when there is an event to delete', async () => {
      const user = userEvent.setup();
      const task = fakeTask({ ...due, calendarSyncEnabled: true, calendarEventId: 'event-1' });
      const { store, authStore, providers } = setup(task, [], null, { calendarAccess: false });
      await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

      await user.click(screen.getByLabelText('Sync with Google Calendar'));

      expect(authStore.requestCalendarAccess).toHaveBeenCalledTimes(1);
      expect(store.updateTask).toHaveBeenCalledWith('t1', { calendarSyncEnabled: false });
    });

    it('keeps sync on when access to delete the event is refused', async () => {
      const user = userEvent.setup();
      const task = fakeTask({ ...due, calendarSyncEnabled: true, calendarEventId: 'event-1' });
      const { store, authStore, providers } = setup(task, [], null, { calendarAccess: false });
      authStore.requestCalendarAccess.mockRejectedValue(new CalendarAccessError('cancelled'));
      await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

      const toggle = screen.getByLabelText('Sync with Google Calendar');
      await user.click(toggle);

      await waitFor(() => expect(toggle).toBeChecked());
      expect(store.updateTask).not.toHaveBeenCalled();
    });

    it("turns sync off without asking when there's no event to delete", async () => {
      const user = userEvent.setup();
      const task = fakeTask({ ...due, calendarSyncEnabled: true });
      const { store, authStore, providers } = setup(task, [], null, { calendarAccess: false });
      await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

      await user.click(screen.getByLabelText('Sync with Google Calendar'));

      expect(authStore.requestCalendarAccess).not.toHaveBeenCalled();
      expect(store.updateTask).toHaveBeenCalledWith('t1', { calendarSyncEnabled: false });
    });
  });

  it('updates the start date when the calendar range emits a different value', async () => {
    const task = fakeTask({ startDate: ts(new Date(2026, 0, 1)) });
    const { store, providers } = setup(task);
    const view = await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

    // Same date — no update should fire.
    view.fixture.componentInstance['onStartDateChange'](new Date(2026, 0, 1));
    expect(store.updateTask).not.toHaveBeenCalled();

    // Different date — persists.
    view.fixture.componentInstance['onStartDateChange'](new Date(2026, 0, 10));
    expect(store.updateTask).toHaveBeenCalledWith('t1', { startDate: new Date(2026, 0, 10) });

    // Undefined — clears (branch: date is undefined).
    store.updateTask.mockClear();
    view.fixture.componentInstance['onStartDateChange'](undefined);
    expect(store.updateTask).toHaveBeenCalledWith('t1', { startDate: null });
  });

  it('updates the due date when the calendar range emits a different value', async () => {
    const task = fakeTask({ dueDate: ts(new Date(2026, 0, 5)) });
    const { store, providers } = setup(task);
    const view = await render(TaskSprintTab, { providers, inputs: { task, boardId: 'board-1' } });

    view.fixture.componentInstance['onEndDateChange'](new Date(2026, 0, 5));
    expect(store.updateTask).not.toHaveBeenCalled();

    view.fixture.componentInstance['onEndDateChange'](new Date(2026, 0, 15));
    expect(store.updateTask).toHaveBeenCalledWith('t1', { dueDate: new Date(2026, 0, 15) });

    store.updateTask.mockClear();
    view.fixture.componentInstance['onEndDateChange'](undefined);
    expect(store.updateTask).toHaveBeenCalledWith('t1', { dueDate: null });
  });
});
