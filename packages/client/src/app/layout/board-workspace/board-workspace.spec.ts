import { signal } from '@angular/core';
import { render, screen } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { onSnapshot } from 'firebase/firestore';
import { FIRESTORE_DB } from '../../core/firebase/firebase.config';
import { AuthStore } from '../../core/auth/auth.store';
import { ThemeService } from '../../core/theme/theme.service';
import { UserService } from '../../core/services/user.service';
import { UserBoardsStore } from '../../features/boards/data/user-boards.store';
import { BoardWorkspace } from './board-workspace';
import { OrganizationStore } from '../../core/organization/organization.store';
import { OrganizationSwitcher } from '../../core/organization/organization-switcher';
import { fakeOrganizationStore } from '../../../testing/fake-organization-store';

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
  onSnapshot: vi.fn(() => vi.fn()),
}));

function stubMatchMedia(matches = false) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      // CDK's BreakpointObserver still uses the legacy MediaQueryList API.
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
}

function commonProviders(boardId: string | null, boards: { id: string; title: string }[] = []) {
  return [
    provideRouter([]),
    { provide: FIRESTORE_DB, useValue: {} },
    {
      provide: ActivatedRoute,
      useValue: { paramMap: of(convertToParamMap(boardId ? { boardId } : {})) },
    },
    { provide: AuthStore, useValue: { user: signal({ uid: 'u1' }) } },
    { provide: OrganizationStore, useValue: fakeOrganizationStore({ org: null }) },
    { provide: OrganizationSwitcher, useValue: { switchTo: vi.fn() } },
    { provide: ThemeService, useValue: { mode: signal('system'), setMode: vi.fn() } },
    {
      provide: UserBoardsStore,
      useValue: {
        boards: signal(boards),
        sidebar: signal([]),
        folders: signal([]),
        isLoading: signal(false),
        sharedWithYou: signal([]),
        currentUserId: signal('u1'),
        createBoard: vi.fn(),
        renameBoard: vi.fn(),
        deleteBoard: vi.fn(),
      },
    },
  ];
}

describe('BoardWorkspace', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the empty state when no board is selected', async () => {
    stubMatchMedia();
    await render(BoardWorkspace, { providers: commonProviders(null) });

    expect(
      screen.getByText(/select a board from the sidebar or create a new one/i),
    ).toBeInTheDocument();
  });

  it('shows placeholder lists while the selected board resolves', async () => {
    stubMatchMedia();
    await render(BoardWorkspace, { providers: commonProviders('board-1') });

    expect(screen.getByRole('status', { name: 'Loading lists' })).toBeInTheDocument();
  });

  it('shows a spinner rather than placeholder lists while a board loads in the timeline', async () => {
    stubMatchMedia();
    const user = userEvent.setup();
    await render(BoardWorkspace, { providers: commonProviders('board-1') });

    await user.click(screen.getByRole('button', { name: /timeline view/i }));

    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading lists' })).not.toBeInTheDocument();
  });

  it('shows "board not found" once loading settles with no board', async () => {
    stubMatchMedia();
    vi.mocked(onSnapshot).mockImplementation((_ref: unknown, onNext: unknown) => {
      // Shaped to satisfy both doc listeners (`exists`) and collection listeners (`docs`).
      (onNext as (snapshot: unknown) => void)({ exists: () => false, docs: [] });
      return vi.fn();
    });

    await render(BoardWorkspace, { providers: commonProviders('missing-board') });

    expect(await screen.findByText('Board not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /go to boards/i })).toHaveAttribute('href', '/');
  });

  it("says a board whose read is refused isn't found, rather than offering a Retry", async () => {
    stubMatchMedia();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The rules refuse a board you aren't on and one that doesn't exist alike.
    vi.mocked(onSnapshot).mockImplementation(
      (_ref: unknown, _onNext: unknown, onError: unknown) => {
        (onError as (error: unknown) => void)(
          Object.assign(new Error('Missing or insufficient permissions.'), {
            code: 'permission-denied',
          }),
        );
        return vi.fn();
      },
    );

    await render(BoardWorkspace, { providers: commonProviders('someone-elses-board') });

    expect(await screen.findByText('Board not found')).toBeInTheDocument();
    expect(
      screen.getByText("You don't have access to this board, or it doesn't exist."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load this board")).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    logged.mockRestore();
  });

  it("says the board couldn't load, not that it's empty, and loads it on Retry", async () => {
    const user = userEvent.setup();
    stubMatchMedia();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    let listsFail = true;
    vi.mocked(onSnapshot).mockImplementation((ref: unknown, onNext: unknown, onError: unknown) => {
      const path = (ref as { path?: string }).path ?? (ref as { ref: { path: string } }).ref.path;
      if (path === 'boards/board-1/lists' && listsFail) {
        (onError as (error: unknown) => void)(new Error('unavailable'));
      } else {
        (onNext as (snapshot: unknown) => void)({
          exists: () => true,
          id: 'board-1',
          data: () => ({ title: 'My Board', ownerId: 'u1', collaborators: [] }),
          docs: [],
        });
      }
      return vi.fn();
    });

    await render(BoardWorkspace, {
      providers: [
        ...commonProviders('board-1'),
        { provide: UserService, useValue: { getUsersByIds: vi.fn().mockResolvedValue([]) } },
      ],
    });

    expect(await screen.findByText("Couldn't load this board")).toBeInTheDocument();
    expect(screen.queryByText(/no lists yet/i)).not.toBeInTheDocument();

    listsFail = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText(/no lists yet/i)).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load this board")).not.toBeInTheDocument();
    logged.mockRestore();
  });

  it('renders the kanban board by default and switches to the timeline view', async () => {
    const user = userEvent.setup();
    stubMatchMedia();
    const callbacks = new Map<string, (snapshot: unknown) => void>();
    vi.mocked(onSnapshot).mockImplementation((ref: unknown, onNext: unknown) => {
      const path = (ref as { path?: string }).path ?? (ref as { ref: { path: string } }).ref.path;
      callbacks.set(path, onNext as (snapshot: unknown) => void);
      return vi.fn();
    });

    await render(BoardWorkspace, {
      providers: [
        ...commonProviders('board-1'),
        { provide: UserService, useValue: { getUsersByIds: vi.fn().mockResolvedValue([]) } },
      ],
    });

    callbacks.get('boards/board-1')!({
      exists: () => true,
      id: 'board-1',
      data: () => ({ title: 'My Board', ownerId: 'u1', collaborators: [] }),
    });
    // Resolve the lists collection to empty so KanbanBoard leaves its loading
    // state (it now shows a spinner until the first lists snapshot arrives).
    callbacks.get('boards/board-1/lists')!({ docs: [] });

    // With the board loaded and no lists, KanbanBoard shows its "No lists yet"
    // empty state (whose Create-list button replaced the always-visible "Add
    // another list" control). That empty-state heading is enough to prove the
    // kanban view is the default before we switch to the timeline.
    expect(await screen.findByText(/no lists yet/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /timeline view/i }));

    expect(await screen.findByText(/no lists in this board/i)).toBeInTheDocument();
  });

  it("keeps the sidebar's board controls while the next board loads", async () => {
    stubMatchMedia();
    const callbacks = new Map<string, (snapshot: unknown) => void>();
    vi.mocked(onSnapshot).mockImplementation((ref: unknown, onNext: unknown) => {
      const path = (ref as { path?: string }).path ?? (ref as { ref: { path: string } }).ref.path;
      callbacks.set(path, onNext as (snapshot: unknown) => void);
      return vi.fn();
    });
    const paramMap = new BehaviorSubject(convertToParamMap({ boardId: 'board-1' }));

    const { fixture } = await render(BoardWorkspace, {
      providers: [
        ...commonProviders('board-1', [
          { id: 'board-1', title: 'My Board' },
          { id: 'board-2', title: 'Next Board' },
        ]),
        { provide: ActivatedRoute, useValue: { paramMap } },
        { provide: UserService, useValue: { getUsersByIds: vi.fn().mockResolvedValue([]) } },
      ],
    });
    callbacks.get('boards/board-1')!({
      exists: () => true,
      id: 'board-1',
      data: () => ({ title: 'My Board', ownerId: 'u1', collaborators: [] }),
    });
    await fixture.whenStable();
    expect(screen.getByRole('heading', { name: 'My Board' })).toBeInTheDocument();

    // board-2's document hasn't arrived yet.
    paramMap.next(convertToParamMap({ boardId: 'board-2' }));
    await fixture.whenStable();

    expect(screen.getByRole('heading', { name: 'Next Board' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /kanban view/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /board settings/i })).toBeInTheDocument();
  });

  it('collapses and expands the sidebar via the burger button', async () => {
    const user = userEvent.setup();
    stubMatchMedia(false); // desktop
    await render(BoardWorkspace, { providers: commonProviders(null) });

    const menu = screen.getByRole('button', { name: 'menu' });
    expect(menu).toHaveAttribute('aria-expanded', 'true');
    // Expanded sidebar shows the labelled Create-board button; collapsed swaps
    // it for an icon-only variant that keeps `aria-label="Create board"`, so
    // assert on the visible text to distinguish the two states.
    expect(screen.getByText(/^create board$/i)).toBeInTheDocument();

    await user.click(menu);

    expect(menu).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/^create board$/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create board/i })).toHaveAttribute('size', 'icon');

    await user.click(menu);

    expect(menu).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/^create board$/i)).toBeInTheDocument();
  });

  it('opens the board settings dialog when the sidebar emits settings', async () => {
    const user = userEvent.setup();
    stubMatchMedia();
    const callbacks = new Map<string, (snapshot: unknown) => void>();
    vi.mocked(onSnapshot).mockImplementation((ref: unknown, onNext: unknown) => {
      const path = (ref as { path?: string }).path ?? (ref as { ref: { path: string } }).ref.path;
      callbacks.set(path, onNext as (snapshot: unknown) => void);
      return vi.fn();
    });

    await render(BoardWorkspace, {
      providers: [
        ...commonProviders('board-1'),
        { provide: UserService, useValue: { getUsersByIds: vi.fn().mockResolvedValue([]) } },
      ],
    });

    // Load a board so the settings button and the settings dialog view child appear.
    callbacks.get('boards/board-1')!({
      exists: () => true,
      id: 'board-1',
      data: () => ({ title: 'My Board', ownerId: 'u1', collaborators: [] }),
    });

    await user.click(await screen.findByRole('button', { name: /board settings/i }));

    expect(await screen.findByRole('heading', { name: /board settings/i })).toBeInTheDocument();
  });
});
