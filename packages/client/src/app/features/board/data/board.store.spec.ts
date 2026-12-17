import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { collection, doc, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import { AuthStore } from '../../../core/auth/auth.store';
import { BoardService } from '../../../core/services/board.service';
import { SyncService } from '../../../core/services/sync.service';
import { UserService } from '../../../core/services/user.service';
import { BoardStore, LIST_FULL_MESSAGE } from './board.store';
import { MAX_TASKS_PER_LIST } from '../list-limit';
import { OrganizationStore } from '../../../core/organization/organization.store';
import { OrganizationSwitcher } from '../../../core/organization/organization-switcher';
import {
  acme,
  fakeOrganizationStore,
  person,
  type FakeOrganizationStore,
} from '../../../../testing/fake-organization-store';

type SnapshotCallback = (snapshot: unknown) => void;

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segments: string[]) => ({
    type: 'collection',
    path: segments.join('/'),
  })),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ type: 'doc', path: segments.join('/') })),
  query: vi.fn((ref: unknown, ...constraints: unknown[]) => ({ type: 'query', ref, constraints })),
  orderBy: vi.fn((field: string) => ({ orderBy: field })),
  where: vi.fn((field: string, op: string, value: unknown) => ({ where: [field, op, value] })),
  limit: vi.fn((count: number) => ({ limit: count })),
  onSnapshot: vi.fn(),
}));

function docSnapshot(id: string, data: Record<string, unknown> | undefined) {
  return { exists: () => data !== undefined, id, data: () => data };
}

function collectionSnapshot(docs: { id: string; data: Record<string, unknown> }[]) {
  return { docs: docs.map((d) => ({ id: d.id, data: () => d.data })) };
}

describe('BoardStore', () => {
  let organizationStore: FakeOrganizationStore;
  let switcher: { switchTo: ReturnType<typeof vi.fn> };
  let paramMap$: BehaviorSubject<ReturnType<typeof convertToParamMap>>;
  let onSnapshotCallbacks: Map<string, SnapshotCallback>;
  let boardService: {
    addList: ReturnType<typeof vi.fn>;
    updateList: ReturnType<typeof vi.fn>;
    deleteList: ReturnType<typeof vi.fn>;
    reorderLists: ReturnType<typeof vi.fn>;
    addTask: ReturnType<typeof vi.fn>;
    updateTask: ReturnType<typeof vi.fn>;
    deleteTask: ReturnType<typeof vi.fn>;
    moveTask: ReturnType<typeof vi.fn>;
    migrateTaskToBoard: ReturnType<typeof vi.fn>;
    addTaskHistory: ReturnType<typeof vi.fn>;
    updateBoard: ReturnType<typeof vi.fn>;
  };
  let syncService: {
    syncTaskToCalendar: ReturnType<typeof vi.fn>;
    unlinkTaskFromCalendar: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    organizationStore = fakeOrganizationStore({ org: null });
    switcher = { switchTo: vi.fn().mockResolvedValue(undefined) };
    vi.clearAllMocks();
    paramMap$ = new BehaviorSubject(convertToParamMap({ boardId: 'board-1' }));
    onSnapshotCallbacks = new Map();
    boardService = {
      addList: vi.fn().mockResolvedValue({ id: 'list-new' }),
      updateList: vi.fn().mockResolvedValue(undefined),
      deleteList: vi.fn().mockResolvedValue(undefined),
      reorderLists: vi.fn().mockResolvedValue(undefined),
      addTask: vi.fn().mockResolvedValue({ id: 'task-new' }),
      updateTask: vi.fn().mockResolvedValue(undefined),
      deleteTask: vi.fn().mockResolvedValue(undefined),
      moveTask: vi.fn().mockResolvedValue(undefined),
      migrateTaskToBoard: vi.fn().mockResolvedValue('task-new-id'),
      addTaskHistory: vi.fn().mockResolvedValue(undefined),
      updateBoard: vi.fn().mockResolvedValue(undefined),
    };
    syncService = {
      syncTaskToCalendar: vi.fn().mockResolvedValue(null),
      unlinkTaskFromCalendar: vi.fn().mockResolvedValue(undefined),
    };

    vi.mocked(onSnapshot).mockImplementation((ref: unknown, onNext: unknown) => {
      const path =
        (ref as { path?: string; ref?: { path: string } }).path ??
        (ref as { ref: { path: string } }).ref.path;
      onSnapshotCallbacks.set(path, onNext as SnapshotCallback);
      return vi.fn(); // unsubscribe
    });

    TestBed.configureTestingModule({
      providers: [
        { provide: FIRESTORE_DB, useValue: {} },
        { provide: ActivatedRoute, useValue: { paramMap: paramMap$ } },
        { provide: AuthStore, useValue: { user: signal({ uid: 'u1' }) } },
        { provide: OrganizationStore, useValue: organizationStore },
        { provide: OrganizationSwitcher, useValue: switcher },
        { provide: BoardService, useValue: boardService },
        { provide: SyncService, useValue: syncService },
        { provide: UserService, useValue: { getUsersByIds: vi.fn().mockResolvedValue([]) } },
        BoardStore,
      ],
    });
  });

  it('reads boardId from the active route and builds board/lists/tasks/labels/sprints refs from it', () => {
    const store = TestBed.inject(BoardStore);
    TestBed.flushEffects();

    expect(store.boardId()).toBe('board-1');
    expect(doc).toHaveBeenCalledWith({}, 'boards', 'board-1');
    expect(collection).toHaveBeenCalledWith({}, 'boards', 'board-1', 'lists');
    expect(collection).toHaveBeenCalledWith({}, 'boards', 'board-1', 'tasks');
    expect(collection).toHaveBeenCalledWith({}, 'boards', 'board-1', 'labels');
    expect(collection).toHaveBeenCalledWith({}, 'boards', 'board-1', 'sprints');
    expect(query).toHaveBeenCalledWith(expect.objectContaining({ path: 'boards/board-1/lists' }), {
      orderBy: 'order',
    });
  });

  describe('in an organization', () => {
    const globe = { ...acme, id: 'globe', name: 'Globe' };

    function showBoard(data: Record<string, unknown>) {
      onSnapshotCallbacks.get('boards/board-1')!(docSnapshot('board-1', data));
      TestBed.flushEffects();
    }

    function workIn(org: typeof acme | null, members = [person('u1', 'Una', 'member')]) {
      organizationStore.organizations.set([acme, globe]);
      organizationStore.currentOrg.set(org);
      organizationStore.members.set(members);
    }

    const ids = (people: { id: string; isExternal?: boolean }[]) =>
      people.map((p) => `${p.id}${p.isExternal ? ' (external)' : ''}`);

    it('knows whether the person owns the board or it is shared with them', () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      expect(store.isOnBoard()).toBe(false);

      showBoard({ ownerId: 'u1', collaborators: [] });
      expect(store.isOnBoard()).toBe(true);
      showBoard({ ownerId: 'u2', collaborators: ['u1'] });
      expect(store.isOnBoard()).toBe(true);
      showBoard({ ownerId: 'u2', collaborators: [], orgId: 'acme', visibility: 'organization' });
      expect(store.isOnBoard()).toBe(false);
    });

    it('marks the people on the board from outside its organization', () => {
      workIn(acme);
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();

      showBoard({ ownerId: 'u1', collaborators: ['gil'], orgId: 'acme', visibility: 'private' });

      expect(store.organization()).toBe(acme);
      expect(ids(store.people())).toEqual(['u1', 'gil (external)']);
      expect(ids(store.collaborators())).toEqual(['u1', 'gil (external)']);
    });

    it('offers everyone in the organization once the board is open to it', () => {
      workIn(acme, [person('u1', 'Una', 'member'), person('mo', 'Mo Member', 'member')]);
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();

      showBoard({
        ownerId: 'u1',
        collaborators: ['gil'],
        orgId: 'acme',
        visibility: 'organization',
      });

      expect(ids(store.people())).toEqual(['u1', 'gil (external)']);
      expect(store.collaborators()).toEqual([
        ...store.people(),
        { id: 'mo', email: 'mo@example.com', name: 'Mo Member', photoURL: null, isOwner: false },
      ]);
    });

    it("marks no one while it can't tell who's in the board's organization", () => {
      workIn(acme);
      organizationStore.membersLoaded.set(false);
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();

      showBoard({
        ownerId: 'u1',
        collaborators: ['gil'],
        orgId: 'acme',
        visibility: 'organization',
      });
      expect(ids(store.collaborators())).toEqual(['u1', 'gil']);

      organizationStore.membersLoaded.set(true);
      organizationStore.currentOrg.set(globe);
      expect(store.organization()).toBeNull();
      expect(ids(store.collaborators())).toEqual(['u1', 'gil']);
    });

    it("switches, staying on the page, to the board's organization when it's another of theirs", () => {
      workIn(acme);
      TestBed.inject(BoardStore);
      TestBed.flushEffects();

      showBoard({ ownerId: 'u1', collaborators: [], orgId: 'globe' });
      expect(switcher.switchTo).toHaveBeenCalledExactlyOnceWith('globe', { stay: true });

      // Once for the board: switching away again isn't undone.
      showBoard({ ownerId: 'u1', collaborators: [], orgId: 'globe', title: 'Renamed' });
      expect(switcher.switchTo).toHaveBeenCalledTimes(1);
    });

    it("waits for the person's organizations before following the board into its own", () => {
      workIn(acme);
      organizationStore.organizations.set(undefined);
      TestBed.inject(BoardStore);
      TestBed.flushEffects();

      showBoard({ ownerId: 'u1', collaborators: [], orgId: 'globe' });
      expect(switcher.switchTo).not.toHaveBeenCalled();

      organizationStore.organizations.set([acme, globe]);
      TestBed.flushEffects();
      expect(switcher.switchTo).toHaveBeenCalledWith('globe', { stay: true });
    });

    it.each([
      ['in the organization being worked in', { orgId: 'acme' }],
      ['from an organization they are not in', { orgId: 'elsewhere' }],
      ['from before organizations', {}],
    ])('stays put for a board %s', (_case, extra) => {
      workIn(acme);
      TestBed.inject(BoardStore);
      TestBed.flushEffects();

      showBoard({ ownerId: 'u1', collaborators: [], ...extra });

      expect(switcher.switchTo).not.toHaveBeenCalled();
    });
  });

  it('reflects live snapshot data through the exposed signals', () => {
    const store = TestBed.inject(BoardStore);
    TestBed.flushEffects();

    onSnapshotCallbacks.get('boards/board-1')!(docSnapshot('board-1', { title: 'My board' }));
    onSnapshotCallbacks.get('boards/board-1/tasks')!(
      collectionSnapshot([{ id: 'task-1', data: { title: 'Task 1' } }]),
    );

    expect(store.board()).toEqual({ id: 'board-1', title: 'My board' });
    expect(store.tasks()).toEqual([{ id: 'task-1', title: 'Task 1' }]);
  });

  it('reports isLoading while a board is selected but its first snapshot has not arrived', () => {
    const store = TestBed.inject(BoardStore);
    TestBed.flushEffects();

    expect(store.isLoading()).toBe(true);

    onSnapshotCallbacks.get('boards/board-1')!(docSnapshot('board-1', { title: 'My board' }));

    expect(store.isLoading()).toBe(false);
  });

  it("reports a load error when the lists or tasks can't be read, and retries only what failed", () => {
    const failures = new Map<string, (error: unknown) => void>();
    vi.mocked(onSnapshot).mockImplementation((ref: unknown, onNext: unknown, onError?: unknown) => {
      const path =
        (ref as { path?: string; ref?: { path: string } }).path ??
        (ref as { ref: { path: string } }).ref.path;
      onSnapshotCallbacks.set(path, onNext as SnapshotCallback);
      failures.set(path, onError as (error: unknown) => void);
      return vi.fn();
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = TestBed.inject(BoardStore);
    TestBed.flushEffects();
    expect(store.loadError()).toBeNull();

    const boom = new Error('unavailable');
    failures.get('boards/board-1/lists')!(boom);
    TestBed.flushEffects();
    expect(store.loadError()).toBe(boom);

    const listens = vi.mocked(onSnapshot).mock.calls.length;
    store.retryLoad();
    TestBed.flushEffects();

    // Only the lists listen again; the board and tasks were fine.
    expect(vi.mocked(onSnapshot).mock.calls.length).toBe(listens + 1);
    expect(store.loadError()).toBeNull();
    expect(store.isLoadingLists()).toBe(true);
    logged.mockRestore();
  });

  it('leaves a refused board as not found, not a load error, whichever read is refused first', () => {
    const failures = new Map<string, (error: unknown) => void>();
    vi.mocked(onSnapshot).mockImplementation((ref: unknown, onNext: unknown, onError?: unknown) => {
      const path =
        (ref as { path?: string; ref?: { path: string } }).path ??
        (ref as { ref: { path: string } }).ref.path;
      onSnapshotCallbacks.set(path, onNext as SnapshotCallback);
      failures.set(path, onError as (error: unknown) => void);
      return vi.fn();
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refused = () =>
      Object.assign(new Error('Missing or insufficient permissions.'), {
        code: 'permission-denied',
      });
    const store = TestBed.inject(BoardStore);
    TestBed.flushEffects();

    failures.get('boards/board-1/tasks')!(
      Object.assign(new Error('unavailable'), { code: 'unavailable' }),
    );
    failures.get('boards/board-1/lists')!(refused());
    TestBed.flushEffects();
    expect(store.loadError()).toBeNull();
    expect(store.isLoading()).toBe(true);

    failures.get('boards/board-1')!(refused());
    TestBed.flushEffects();
    expect(store.loadError()).toBeNull();
    expect(store.isLoading()).toBe(false);
    expect(store.board()).toBeNull();
    logged.mockRestore();
  });

  it('reports isLoadingLists until the lists snapshot arrives, then false even when empty', () => {
    const store = TestBed.inject(BoardStore);
    TestBed.flushEffects();

    expect(store.isLoadingLists()).toBe(true);

    // An empty snapshot still resolves the load — a board with genuinely no lists.
    onSnapshotCallbacks.get('boards/board-1/lists')!(collectionSnapshot([]));

    expect(store.isLoadingLists()).toBe(false);
  });

  it('is not loading when no board is selected at all', () => {
    paramMap$.next(convertToParamMap({}));
    const store = TestBed.inject(BoardStore);
    TestBed.flushEffects();

    expect(store.boardId()).toBeNull();
    expect(store.isLoading()).toBe(false);
    expect(store.board()).toBeNull();
  });

  it('clears to undefined immediately when switching boards, before the new snapshot arrives', () => {
    const store = TestBed.inject(BoardStore);
    TestBed.flushEffects();
    onSnapshotCallbacks.get('boards/board-1')!(docSnapshot('board-1', { title: 'Board One' }));
    expect(store.board()).toEqual({ id: 'board-1', title: 'Board One' });

    paramMap$.next(convertToParamMap({ boardId: 'board-2' }));
    TestBed.flushEffects();

    expect(store.board()).toBeUndefined();

    onSnapshotCallbacks.get('boards/board-2')!(docSnapshot('board-2', { title: 'Board Two' }));
    expect(store.board()).toEqual({ id: 'board-2', title: 'Board Two' });
  });

  describe('listsWithTasks', () => {
    it('sorts lists by order and groups each list’s tasks (also order-sorted)', () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();

      onSnapshotCallbacks.get('boards/board-1/lists')!(
        collectionSnapshot([
          { id: 'list-b', data: { title: 'B', order: 'a1' } },
          { id: 'list-a', data: { title: 'A', order: 'a0' } },
        ]),
      );
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([
          { id: 't2', data: { listId: 'list-a', order: 'a1' } },
          { id: 't1', data: { listId: 'list-a', order: 'a0' } },
          { id: 't3', data: { listId: 'list-b', order: 'a0' } },
        ]),
      );

      const result = store.listsWithTasks();
      expect(result.map((l) => l.id)).toEqual(['list-a', 'list-b']);
      expect(result[0].tasks.map((t) => t.id)).toEqual(['t1', 't2']);
      expect(result[1].tasks.map((t) => t.id)).toEqual(['t3']);
    });
  });

  describe('filtering', () => {
    function seedForFilters() {
      onSnapshotCallbacks.get('boards/board-1/lists')!(
        collectionSnapshot([{ id: 'list-a', data: { title: 'A', order: 'a0' } }]),
      );
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([
          {
            id: 't1',
            data: { listId: 'list-a', order: 'a0', assignedTo: ['u1'], labelIds: ['l1'] },
          },
          {
            id: 't2',
            data: { listId: 'list-a', order: 'a1', assignedTo: ['u2'], labelIds: ['l2'] },
          },
          { id: 't3', data: { listId: 'list-a', order: 'a2' } },
        ]),
      );
    }

    it('shows all tasks when no filters are set', () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      seedForFilters();

      expect(store.listsWithTasks()[0].tasks.map((t) => t.id)).toEqual(['t1', 't2', 't3']);
    });

    it('assigneeFilter narrows tasks to those assigned to any selected user', () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      seedForFilters();

      store.assigneeFilter.set(['u1']);

      expect(store.listsWithTasks()[0].tasks.map((t) => t.id)).toEqual(['t1']);
    });

    it('labelFilter narrows tasks to those with any selected label', () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      seedForFilters();

      store.labelFilter.set(['l2']);

      expect(store.listsWithTasks()[0].tasks.map((t) => t.id)).toEqual(['t2']);
    });

    it('combines assigneeFilter and labelFilter with AND semantics', () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      seedForFilters();

      store.assigneeFilter.set(['u2']);
      store.labelFilter.set(['l1']);

      expect(store.listsWithTasks()[0].tasks).toEqual([]);
    });
  });

  describe('mutations', () => {
    it('addTask includes the current user id', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();

      await store.addTask('list-1', { title: 'New task' });

      expect(boardService.addTask).toHaveBeenCalledWith(
        'board-1',
        'list-1',
        { title: 'New task' },
        'u1',
      );
    });

    it('updateTask records field-change history for a known task', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([{ id: 't1', data: { title: 'Old', listId: 'list-1' } }]),
      );

      await store.updateTask('t1', { title: 'New' });

      expect(boardService.updateTask).toHaveBeenCalledWith('board-1', 't1', { title: 'New' });
      expect(boardService.addTaskHistory).toHaveBeenCalledWith(
        'board-1',
        't1',
        expect.arrayContaining([
          expect.objectContaining({ action: 'field_changed', field: 'title' }),
        ]),
      );
    });

    it('moveTask logs a moved entry when the list changes', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      onSnapshotCallbacks.get('boards/board-1/lists')!(
        collectionSnapshot([
          { id: 'list-1', data: { title: 'To Do', order: 'a0' } },
          { id: 'list-2', data: { title: 'Done', order: 'a1' } },
        ]),
      );
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([{ id: 't1', data: { title: 'X', listId: 'list-1', order: 'a0' } }]),
      );

      await store.moveTask('t1', 'list-2', 'a5');

      expect(boardService.addTaskHistory).toHaveBeenCalledWith('board-1', 't1', [
        expect.objectContaining({
          action: 'moved',
          metadata: { fromListName: 'To Do', toListName: 'Done' },
        }),
      ]);
      // Neither list is archival, so the archive flag is left untouched (undefined).
      expect(boardService.moveTask).toHaveBeenCalledWith(
        'board-1',
        't1',
        'list-2',
        'a5',
        undefined,
      );
    });

    it('moveTaskToList appends the task to the end of the destination list and logs history', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      onSnapshotCallbacks.get('boards/board-1/lists')!(
        collectionSnapshot([
          { id: 'list-1', data: { title: 'To Do', order: 'a0' } },
          { id: 'list-2', data: { title: 'Done', order: 'a1' } },
        ]),
      );
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([
          { id: 't1', data: { title: 'X', listId: 'list-1', order: 'a0' } },
          { id: 't2', data: { title: 'Y', listId: 'list-2', order: 'a0' } },
        ]),
      );

      await store.moveTaskToList('t1', 'list-2');

      const [, taskId, destListId, order] = boardService.moveTask.mock.calls[0];
      expect(taskId).toBe('t1');
      expect(destListId).toBe('list-2');
      expect(order > 'a0').toBe(true); // placed after t2, i.e. appended at the end
      expect(boardService.addTaskHistory).toHaveBeenCalledWith('board-1', 't1', [
        expect.objectContaining({
          action: 'moved',
          metadata: { fromListName: 'To Do', toListName: 'Done' },
        }),
      ]);
    });

    it('moveTaskToList is a no-op when the task is already in the destination list', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([{ id: 't1', data: { title: 'X', listId: 'list-1', order: 'a0' } }]),
      );

      await store.moveTaskToList('t1', 'list-1');

      expect(boardService.moveTask).not.toHaveBeenCalled();
    });
  });

  describe('migrateTaskToBoard', () => {
    it('forwards the migration to BoardService with the source board title in metadata', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      onSnapshotCallbacks.get('boards/board-1')!(docSnapshot('board-1', { title: 'Source Board' }));

      const newId = await store.migrateTaskToBoard('t1', 'board-2', 'list-x', 'Target Board');

      expect(newId).toBe('task-new-id');
      expect(boardService.migrateTaskToBoard).toHaveBeenCalledWith(
        'board-1',
        't1',
        'board-2',
        'list-x',
        'u1',
        { fromBoardName: 'Source Board', toBoardName: 'Target Board' },
      );
    });
  });

  describe('calendar sync', () => {
    function seedTask(data: Record<string, unknown>) {
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([{ id: 't1', data: { title: 'X', listId: 'list-1', ...data } }]),
      );
    }

    it('syncTaskToCalendar is called after addTask when sync is on and a due date is set', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      const created = {
        id: 't1',
        listId: 'list-1',
        calendarSyncEnabled: true,
        dueDate: new Date(),
      };
      boardService.addTask.mockResolvedValue(created);

      await store.addTask('list-1', { title: 'X', calendarSyncEnabled: true });
      await Promise.resolve(); // let the fire-and-forget sync land

      expect(syncService.syncTaskToCalendar).toHaveBeenCalledWith('board-1', created);
    });

    it('addTask does not sync when calendarSyncEnabled is false', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      boardService.addTask.mockResolvedValue({
        id: 't1',
        listId: 'list-1',
        calendarSyncEnabled: false,
      });

      await store.addTask('list-1', { title: 'X' });
      await Promise.resolve();

      expect(syncService.syncTaskToCalendar).not.toHaveBeenCalled();
    });

    it('updateTask calls syncTaskToCalendar when sync stays on and a due date is present', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      seedTask({ calendarSyncEnabled: true, dueDate: { toDate: () => new Date() } });

      await store.updateTask('t1', { title: 'Updated' });
      await Promise.resolve();

      expect(syncService.syncTaskToCalendar).toHaveBeenCalled();
    });

    it('updateTask calls unlinkTaskFromCalendar when sync is toggled off', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      seedTask({ calendarSyncEnabled: true, calendarEventId: 'evt-1' });

      await store.updateTask('t1', { calendarSyncEnabled: false });
      await Promise.resolve();

      expect(syncService.unlinkTaskFromCalendar).toHaveBeenCalled();
      expect(syncService.syncTaskToCalendar).not.toHaveBeenCalled();
    });

    it('updateTask does not sync when calendarSyncEnabled stays off', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      seedTask({ calendarSyncEnabled: false });

      await store.updateTask('t1', { title: 'Updated' });
      await Promise.resolve();

      expect(syncService.syncTaskToCalendar).not.toHaveBeenCalled();
      expect(syncService.unlinkTaskFromCalendar).not.toHaveBeenCalled();
    });
  });

  describe('drag-and-drop reordering', () => {
    function seedTwoLists(store: BoardStore) {
      onSnapshotCallbacks.get('boards/board-1/lists')!(
        collectionSnapshot([
          { id: 'list-1', data: { title: 'To Do', order: 'a0' } },
          { id: 'list-2', data: { title: 'Done', order: 'a2' } },
        ]),
      );
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([
          { id: 't1', data: { title: 'T1', listId: 'list-1', order: 'a0' } },
          { id: 't2', data: { title: 'T2', listId: 'list-1', order: 'a1' } },
          { id: 't3', data: { title: 'T3', listId: 'list-2', order: 'a0' } },
        ]),
      );
    }

    it('moveTaskToIndex derives an order key placing the task at the target slot', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      seedTwoLists(store);

      // Move t1 to index 0 of list-2 (before t3).
      await store.moveTaskToIndex('t1', 'list-2', 0);

      const [, taskId, destListId, order] = boardService.moveTask.mock.calls[0];
      expect(taskId).toBe('t1');
      expect(destListId).toBe('list-2');
      expect(order < 'a0').toBe(true); // before t3's 'a0'
    });

    it('applies an optimistic override immediately, before the service resolves', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      seedTwoLists(store);

      let resolveMove!: () => void;
      boardService.moveTask.mockImplementation(() => new Promise<void>((r) => (resolveMove = r)));

      const promise = store.moveTaskToIndex('t1', 'list-2', 1);

      // Before the write resolves, listsWithTasks already shows t1 under list-2.
      const list2 = store.listsWithTasks().find((l) => l.id === 'list-2');
      expect(list2?.tasks.map((t) => t.id)).toContain('t1');

      resolveMove();
      await promise;
    });

    it('rolls back the optimistic override when the move fails', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      seedTwoLists(store);
      boardService.moveTask.mockRejectedValue(new Error('offline'));

      await expect(store.moveTaskToIndex('t1', 'list-2', 0)).rejects.toThrow('offline');

      const list1 = store.listsWithTasks().find((l) => l.id === 'list-1');
      expect(list1?.tasks.map((t) => t.id)).toContain('t1'); // reverted to original list
    });

    it('reorderListToIndex derives an order key for the list’s new slot', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      seedTwoLists(store);

      await store.reorderListToIndex('list-2', 0);

      const [, listId, order] = boardService.reorderLists.mock.calls[0];
      expect(listId).toBe('list-2');
      expect(order < 'a0').toBe(true); // before list-1's 'a0'
    });
  });

  describe('list mutations', () => {
    it('addList forwards the input to BoardService with the active board id', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();

      const list = await store.addList({ title: 'New' });

      expect(boardService.addList).toHaveBeenCalledWith('board-1', { title: 'New' });
      expect(list.id).toBe('list-new');
    });

    it('updateListTitle forwards to BoardService with the active board id', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();

      await store.updateListTitle('list-1', { title: 'Renamed' });

      expect(boardService.updateList).toHaveBeenCalledWith('board-1', 'list-1', {
        title: 'Renamed',
      });
    });

    it('deleteList forwards to BoardService with the active board id', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();

      await store.deleteList('list-1');

      expect(boardService.deleteList).toHaveBeenCalledWith('board-1', 'list-1');
    });
  });

  describe('task mutations edge cases', () => {
    it('addTask throws when no user is signed in', async () => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          { provide: FIRESTORE_DB, useValue: {} },
          { provide: ActivatedRoute, useValue: { paramMap: paramMap$ } },
          { provide: AuthStore, useValue: { user: signal(null) } },
          { provide: OrganizationStore, useValue: fakeOrganizationStore({ org: null }) },
          { provide: OrganizationSwitcher, useValue: { switchTo: vi.fn() } },
          { provide: BoardService, useValue: boardService },
          { provide: SyncService, useValue: syncService },
          { provide: UserService, useValue: { getUsersByIds: vi.fn().mockResolvedValue([]) } },
          BoardStore,
        ],
      });

      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();

      await expect(store.addTask('list-1', { title: 'T' })).rejects.toThrow(/not authenticated/i);
      expect(boardService.addTask).not.toHaveBeenCalled();

      // Signed out, no one manages the board.
      onSnapshotCallbacks.get('boards/board-1')!(
        docSnapshot('board-1', { ownerId: 'u1', collaborators: [] }),
      );
      expect(store.isOnBoard()).toBe(false);
    });

    it('deleteTask forwards to BoardService with the active board id', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();

      await store.deleteTask('t1');

      expect(boardService.deleteTask).toHaveBeenCalledWith('board-1', 't1');
    });

    it('moveTask rolls back the optimistic override when the service throws', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      onSnapshotCallbacks.get('boards/board-1/lists')!(
        collectionSnapshot([{ id: 'list-1', data: { title: 'To Do', order: 'a0' } }]),
      );
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([{ id: 't1', data: { title: 'X', listId: 'list-1', order: 'a0' } }]),
      );
      boardService.moveTask.mockRejectedValueOnce(new Error('offline'));

      await expect(store.moveTask('t1', 'list-2', 'a5')).rejects.toThrow('offline');
      // The task-overrides entry for t1 has been cleared, so list-1 still owns t1.
      const list1 = store.listsWithTasks().find((l) => l.id === 'list-1');
      expect(list1?.tasks.map((t) => t.id) ?? []).toContain('t1');
    });

    it('reorderList rolls back the optimistic list-order override when the service throws', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      onSnapshotCallbacks.get('boards/board-1/lists')!(
        collectionSnapshot([
          { id: 'list-1', data: { title: 'To Do', order: 'a0' } },
          { id: 'list-2', data: { title: 'Doing', order: 'a1' } },
        ]),
      );
      boardService.reorderLists.mockRejectedValueOnce(new Error('offline'));

      await expect(store['reorderList']('list-1', 'a5')).rejects.toThrow('offline');
      // After rollback the effective order is unchanged.
      const order = store.listsWithTasks().find((l) => l.id === 'list-1');
      expect(order?.order).toBe('a0');
    });

    it('migrateTaskToBoard throws when no user is signed in', async () => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          { provide: FIRESTORE_DB, useValue: {} },
          { provide: ActivatedRoute, useValue: { paramMap: paramMap$ } },
          { provide: AuthStore, useValue: { user: signal(null) } },
          { provide: OrganizationStore, useValue: fakeOrganizationStore({ org: null }) },
          { provide: OrganizationSwitcher, useValue: { switchTo: vi.fn() } },
          { provide: BoardService, useValue: boardService },
          { provide: SyncService, useValue: syncService },
          { provide: UserService, useValue: { getUsersByIds: vi.fn().mockResolvedValue([]) } },
          BoardStore,
        ],
      });

      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();

      await expect(store.migrateTaskToBoard('t1', 'board-2', 'list-x', 'Target')).rejects.toThrow(
        /not authenticated/i,
      );
      expect(boardService.migrateTaskToBoard).not.toHaveBeenCalled();
    });
  });

  describe('calendar sync failures', () => {
    it('logs but does not throw when calendar sync fails on addTask', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      syncService.syncTaskToCalendar.mockRejectedValueOnce(new Error('quota'));
      boardService.addTask.mockResolvedValue({
        id: 't1',
        listId: 'list-1',
        calendarSyncEnabled: true,
        dueDate: new Date(),
      });

      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();

      await store.addTask('list-1', { title: 'x', calendarSyncEnabled: true });
      // Let the fire-and-forget sync land.
      await Promise.resolve();
      await Promise.resolve();

      expect(consoleError).toHaveBeenCalledWith(
        'Calendar sync failed for new task:',
        expect.any(Error),
      );
      consoleError.mockRestore();
    });

    it('logs but does not throw when calendar sync fails on updateTask', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      syncService.syncTaskToCalendar.mockRejectedValueOnce(new Error('quota'));

      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([
          {
            id: 't1',
            data: {
              title: 'X',
              listId: 'list-1',
              calendarSyncEnabled: true,
              dueDate: { toDate: () => new Date() },
            },
          },
        ]),
      );

      await store.updateTask('t1', { title: 'Renamed' });
      await Promise.resolve();
      await Promise.resolve();

      expect(consoleError).toHaveBeenCalledWith(
        'Calendar sync failed for task update:',
        expect.any(Error),
      );
      consoleError.mockRestore();
    });

    it('moveTask does not log a history entry when the task is unknown', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      // No tasks seeded, so t1 is not found.
      await store.moveTask('t1', 'list-2', 'a1');

      expect(boardService.moveTask).toHaveBeenCalled();
      expect(boardService.addTaskHistory).not.toHaveBeenCalled();
    });

    it('updateTask handles tasks/labels/lists signals that are still undefined', async () => {
      // The signals default to undefined until the first snapshot fires.
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      // Directly call updateTask before any snapshot has fed data; should not throw.
      await expect(store.updateTask('t1', { title: 'no-op' })).resolves.toBeUndefined();

      expect(boardService.updateTask).toHaveBeenCalledWith('board-1', 't1', { title: 'no-op' });
      // No matching existing task → no history call.
      expect(boardService.addTaskHistory).not.toHaveBeenCalled();
    });

    it('moveTask records blank names when the source/target lists are missing from the store', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      // Only seed the tasks — no lists in the store.
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([{ id: 't1', data: { title: 'X', listId: 'list-1', order: 'a0' } }]),
      );

      await store.moveTask('t1', 'list-2', 'a1');

      expect(boardService.addTaskHistory).toHaveBeenCalledWith('board-1', 't1', [
        {
          action: 'moved',
          userId: 'u1',
          metadata: { fromListName: '', toListName: '' },
        },
      ]);
    });
  });

  describe('boardId guard', () => {
    it('every mutation rejects with "No board selected" when the route has no boardId', async () => {
      paramMap$.next(convertToParamMap({}));
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();

      // The mutations throw synchronously from requireBoardId; wrap in
      // Promise.resolve().then() so the assertion sees a rejection either way.
      const wrap = (fn: () => unknown) => Promise.resolve().then(fn);

      await expect(wrap(() => store.addList({ title: 'x' }))).rejects.toThrow(/no board selected/i);
      await expect(wrap(() => store.updateListTitle('l1', { title: 'x' }))).rejects.toThrow(
        /no board selected/i,
      );
      await expect(wrap(() => store.deleteList('l1'))).rejects.toThrow(/no board selected/i);
      await expect(wrap(() => store.deleteTask('t1'))).rejects.toThrow(/no board selected/i);
    });
  });

  describe('migrateTaskToBoard falls back to empty source-board title', () => {
    it('records an empty fromBoardName when the source board doc has not resolved yet', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      // board() signal is still undefined — the source-board title falls back to ''.
      await store.migrateTaskToBoard('t1', 'board-2', 'list-x', 'Target');

      expect(boardService.migrateTaskToBoard).toHaveBeenCalledWith(
        'board-1',
        't1',
        'board-2',
        'list-x',
        'u1',
        expect.objectContaining({ fromBoardName: '', toBoardName: 'Target' }),
      );
    });
  });

  describe('moveTaskToIndex handles missing destination lists', () => {
    it('uses an empty tasks list when the destination list is not in listsWithTasks yet', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      // No lists/tasks fed — listsWithTasks() is empty, so the destList lookup misses.
      await store.moveTaskToIndex('t1', 'ghost-list', 0);

      // The move still fires; the missing destList only affects the derived order key.
      // The ghost list isn't archival, so the archive flag is left untouched (undefined).
      expect(boardService.moveTask).toHaveBeenCalledWith(
        'board-1',
        't1',
        'ghost-list',
        expect.any(String),
        undefined,
      );
    });
  });

  describe('archiving', () => {
    // Configures one archival list ('list-arch'), an active task, and points the
    // shared tasks-collection callback slot at the archived-preview listener that
    // the archival config spins up.
    function setupArchival(): void {
      TestBed.flushEffects();
      onSnapshotCallbacks.get('boards/board-1/lists')!(
        collectionSnapshot([
          { id: 'list-1', data: { title: 'To Do', order: 'a0' } },
          { id: 'list-arch', data: { title: 'Done', order: 'a1' } },
        ]),
      );
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([
          { id: 't-active', data: { title: 'A', listId: 'list-1', order: 'a0', archive: false } },
        ]),
      );
      onSnapshotCallbacks.get('boards/board-1')!(
        docSnapshot('board-1', {
          title: 'B',
          ownerId: 'u1',
          collaborators: [],
          archivalListIds: ['list-arch'],
        }),
      );
      TestBed.flushEffects();
    }

    it('exposes the board’s archival list ids', () => {
      const store = TestBed.inject(BoardStore);
      setupArchival();
      expect(store.archivalListIds()).toEqual(['list-arch']);
    });

    it('streams up to five most-recent archived tasks per archival list', () => {
      const store = TestBed.inject(BoardStore);
      setupArchival();
      // After archival config, the tasks-path callback belongs to the preview listener.
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([
          { id: 'a1', data: { title: 'Old', listId: 'list-arch', order: 'z0', archive: true } },
        ]),
      );

      expect(
        store
          .archivedPreviewByListId()
          .get('list-arch')
          ?.map((t) => t.id),
      ).toEqual(['a1']);
      expect(where).toHaveBeenCalledWith('archive', '==', true);
      expect(limit).toHaveBeenCalledWith(5);
    });

    it('only re-subscribes previews when the archival list set actually changes', () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      const setBoard = (ids: string[]) =>
        onSnapshotCallbacks.get('boards/board-1')!(
          docSnapshot('board-1', {
            title: 'B',
            ownerId: 'u1',
            collaborators: [],
            archivalListIds: ids,
          }),
        );
      setBoard(['list-a']);
      TestBed.flushEffects();
      setBoard(['list-a']); // identical -> distinctUntilChanged filters it out
      TestBed.flushEffects();
      setBoard(['list-b']); // same length, different id -> passes through
      TestBed.flushEffects();

      expect(store.archivalListIds()).toEqual(['list-b']);
    });

    it('archives a task dragged into an archival list', async () => {
      const store = TestBed.inject(BoardStore);
      setupArchival();

      await store.moveTask('t-active', 'list-arch', 'a5');

      expect(boardService.moveTask).toHaveBeenCalledWith(
        'board-1',
        't-active',
        'list-arch',
        'a5',
        true,
      );
      expect(boardService.addTaskHistory).toHaveBeenCalledWith('board-1', 't-active', [
        expect.objectContaining({
          action: 'archived',
          metadata: { fromListName: 'To Do', toListName: 'Done' },
        }),
      ]);
    });

    it('restores a task dragged out of an archival list (found via the preview)', async () => {
      const store = TestBed.inject(BoardStore);
      setupArchival();
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([
          { id: 'a1', data: { title: 'Old', listId: 'list-arch', order: 'z0', archive: true } },
        ]),
      );

      await store.moveTask('a1', 'list-1', 'a9');

      expect(boardService.moveTask).toHaveBeenCalledWith('board-1', 'a1', 'list-1', 'a9', false);
      expect(boardService.addTaskHistory).toHaveBeenCalledWith('board-1', 'a1', [
        expect.objectContaining({
          action: 'unarchived',
          metadata: { fromListName: 'Done', toListName: 'To Do' },
        }),
      ]);
    });

    it('leaves the archive flag untouched when moving between archival lists', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();
      onSnapshotCallbacks.get('boards/board-1')!(
        docSnapshot('board-1', {
          title: 'B',
          ownerId: 'u1',
          collaborators: [],
          archivalListIds: ['list-arch', 'list-arch2'],
        }),
      );
      TestBed.flushEffects();
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([
          { id: 'a1', data: { title: 'Old', listId: 'list-arch', order: 'z0', archive: true } },
        ]),
      );

      await store.moveTask('a1', 'list-arch2', 'a1');

      expect(boardService.moveTask).toHaveBeenCalledWith(
        'board-1',
        'a1',
        'list-arch2',
        'a1',
        undefined,
      );
    });

    it('persists archival list ids via setArchivalListIds', async () => {
      const store = TestBed.inject(BoardStore);
      TestBed.flushEffects();

      await store.setArchivalListIds(['list-arch']);

      expect(boardService.updateBoard).toHaveBeenCalledWith('board-1', {
        archivalListIds: ['list-arch'],
      });
    });
  });

  describe('task limit', () => {
    // list-1 is exactly at the limit, list-2 has room, list-arch is an archive
    // already holding more active-board tasks than the limit would allow.
    function setupLimit(): void {
      TestBed.flushEffects();
      onSnapshotCallbacks.get('boards/board-1/lists')!(
        collectionSnapshot([
          { id: 'list-1', data: { title: 'Doing', order: 'a0' } },
          { id: 'list-2', data: { title: 'Next', order: 'a1' } },
          { id: 'list-arch', data: { title: 'Done', order: 'a2' } },
        ]),
      );
      const inList = (listId: string, count: number, prefix: string) =>
        Array.from({ length: count }, (_, i) => ({
          id: `${prefix}-${i}`,
          data: { title: `T${i}`, listId, order: `a${i}`, archive: false, labelIds: [] },
        }));
      onSnapshotCallbacks.get('boards/board-1/tasks')!(
        collectionSnapshot([
          ...inList('list-1', MAX_TASKS_PER_LIST, 'full'),
          { id: 'room', data: { title: 'R', listId: 'list-2', order: 'a0', archive: false } },
          ...inList('list-arch', MAX_TASKS_PER_LIST, 'arch'),
        ]),
      );
      onSnapshotCallbacks.get('boards/board-1')!(
        docSnapshot('board-1', {
          title: 'B',
          ownerId: 'u1',
          collaborators: [],
          archivalListIds: ['list-arch'],
        }),
      );
      TestBed.flushEffects();
    }

    it('counts active tasks per list and flags only non-archival lists at the limit as full', () => {
      const store = TestBed.inject(BoardStore);
      setupLimit();

      expect(store.taskCountByListId().get('list-1')).toBe(MAX_TASKS_PER_LIST);
      expect(store.isListFull('list-1')).toBe(true);
      expect(store.isListFull('list-2')).toBe(false);
      expect(store.isListFull('list-arch')).toBe(false);
      expect(store.isListFull('unknown')).toBe(false);
    });

    it('ignores board filters when counting, since hidden cards still occupy the list', () => {
      const store = TestBed.inject(BoardStore);
      setupLimit();
      store.labelFilter.set(['nothing-matches']);

      expect(store.listsWithTasks().find((l) => l.id === 'list-1')?.tasks).toEqual([]);
      expect(store.isListFull('list-1')).toBe(true);
    });

    it('addTask rejects without writing when the list is full', async () => {
      const store = TestBed.inject(BoardStore);
      setupLimit();

      await expect(store.addTask('list-1', { title: 'One too many' })).rejects.toThrow(
        LIST_FULL_MESSAGE,
      );
      expect(boardService.addTask).not.toHaveBeenCalled();
    });

    it('moveTask rejects moving a task into a full list from another list', async () => {
      const store = TestBed.inject(BoardStore);
      setupLimit();

      await expect(store.moveTask('room', 'list-1', 'z0')).rejects.toThrow(LIST_FULL_MESSAGE);
      expect(boardService.moveTask).not.toHaveBeenCalled();
    });

    it('moveTask still allows reordering within a full list', async () => {
      const store = TestBed.inject(BoardStore);
      setupLimit();

      await store.moveTask('full-0', 'list-1', 'z0');

      expect(boardService.moveTask).toHaveBeenCalledWith(
        'board-1',
        'full-0',
        'list-1',
        'z0',
        undefined,
      );
    });
  });
});
