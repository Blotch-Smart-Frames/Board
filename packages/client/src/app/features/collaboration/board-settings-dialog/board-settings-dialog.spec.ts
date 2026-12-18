import { signal } from '@angular/core';
import type { Timestamp } from 'firebase/firestore';
import { render, screen, waitFor } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { BoardSettingsDialog } from './board-settings-dialog';
import { BoardService } from '../../../core/services/board.service';
import { UserService } from '../../../core/services/user.service';
import type {
  BoardVisibility,
  Collaborator,
  List,
  Organization,
} from '../../../shared/types/board';
import { AuthStore } from '../../../core/auth/auth.store';
import { OrganizationStore } from '../../../core/organization/organization.store';
import {
  acme,
  customRole,
  fakeOrganizationStore,
  person,
  type FakeOrganizationStore,
} from '../../../../testing/fake-organization-store';

// jsdom lacks these; the archival-lists select touches them when it opens.
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= function scrollIntoViewPolyfill(): void {};

function fakeList(id: string, title: string): List {
  return { id, title, order: 'a0', createdAt: {} as Timestamp };
}

function fakeCollaborator(overrides: Partial<Collaborator> = {}): Collaborator {
  return {
    id: 'u1',
    email: 'owner@example.com',
    name: 'Owner Person',
    photoURL: null,
    isOwner: true,
    ...overrides,
  };
}

async function openWith(
  opts: {
    collaborators?: Collaborator[];
    lists?: List[];
    boardService?: Partial<BoardService>;
    userService?: Partial<UserService>;
    organizationStore?: FakeOrganizationStore;
    organization?: Organization | null;
    visibility?: BoardVisibility;
    canManage?: boolean;
  } = {},
) {
  const boardService = {
    shareBoard: vi.fn().mockResolvedValue(undefined),
    removeCollaborator: vi.fn().mockResolvedValue(undefined),
    setArchivalLists: vi.fn().mockResolvedValue(undefined),
    setVisibility: vi.fn().mockResolvedValue(undefined),
    ...opts.boardService,
  };
  const userService = {
    findUserIdByEmail: vi.fn().mockResolvedValue('u2'),
    ...opts.userService,
  };

  const view = await render(BoardSettingsDialog, {
    inputs: {
      boardId: 'board-1',
      boardTitle: 'My Board',
      collaborators: opts.collaborators ?? [fakeCollaborator()],
      lists: opts.lists ?? [],
      archivalListIds: [],
      organization: opts.organization ?? null,
      visibility: opts.visibility ?? 'private',
      canManage: opts.canManage ?? true,
    },
    providers: [
      { provide: BoardService, useValue: boardService },
      { provide: UserService, useValue: userService },
      { provide: AuthStore, useValue: { user: signal({ uid: 'u1' }) } },
      { provide: OrganizationStore, useValue: opts.organizationStore ?? fakeOrganizationStore() },
    ],
  });
  view.fixture.componentInstance.open();
  view.fixture.detectChanges();
  await view.fixture.whenStable();
  return { ...view, boardService, userService };
}

describe('BoardSettingsDialog', () => {
  it('lists all collaborators, badging the owner and hiding the remove button on them', async () => {
    await openWith({
      collaborators: [
        fakeCollaborator({ id: 'u1', name: 'Alice', isOwner: true }),
        fakeCollaborator({ id: 'u2', name: 'Bob', isOwner: false, email: 'guest@example.com' }),
      ],
    });

    expect(await screen.findByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();
    // The owner row includes an "Owner" badge; the guest row does not.
    expect(screen.getByText(/^owner$/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /remove bob/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove alice/i })).toBeNull();
  });

  it('invites by looking up the user and calling shareBoard', async () => {
    const user = userEvent.setup();
    const { boardService, userService } = await openWith();

    await user.type(await screen.findByLabelText('Invite by email'), 'invited@example.com');
    await user.click(screen.getByRole('button', { name: /invite/i }));

    await waitFor(() =>
      expect(userService.findUserIdByEmail).toHaveBeenCalledWith('invited@example.com'),
    );
    expect(boardService.shareBoard).toHaveBeenCalledWith('board-1', 'u2');
    expect(await screen.findByText(/invitation sent to invited@example.com/i)).toBeInTheDocument();
  });

  it('shows an error when no user matches the invited email and skips shareBoard', async () => {
    const user = userEvent.setup();
    const { boardService } = await openWith({
      userService: { findUserIdByEmail: vi.fn().mockResolvedValue(null) },
    });

    await user.type(await screen.findByLabelText('Invite by email'), 'ghost@example.com');
    await user.click(screen.getByRole('button', { name: /invite/i }));

    expect(
      await screen.findByText(/no user found with email: ghost@example.com/i),
    ).toBeInTheDocument();
    expect(boardService.shareBoard).not.toHaveBeenCalled();
  });

  it('removes a collaborator via BoardService.removeCollaborator', async () => {
    const user = userEvent.setup();
    const { boardService } = await openWith({
      collaborators: [
        fakeCollaborator({ id: 'u1', name: 'Owner', isOwner: true }),
        fakeCollaborator({ id: 'u2', name: 'Guest', isOwner: false }),
      ],
    });

    await user.click(await screen.findByRole('button', { name: /remove guest/i }));

    await waitFor(() =>
      expect(boardService.removeCollaborator).toHaveBeenCalledWith('board-1', 'u2'),
    );
  });

  it('closes when the "Done" footer button is clicked', async () => {
    const user = userEvent.setup();
    await openWith();

    await user.click(await screen.findByRole('button', { name: /done/i }));

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /done/i })).not.toBeInTheDocument(),
    );
  });

  it('closes when the invite form emits escape', async () => {
    const user = userEvent.setup();
    await openWith();

    // The invite form escapes on the Escape key.
    await user.type(await screen.findByLabelText('Invite by email'), '{Escape}');

    await waitFor(() => expect(screen.queryByLabelText('Invite by email')).not.toBeInTheDocument());
  });

  it('copies the current URL and surfaces a transient success banner', async () => {
    vi.useFakeTimers();
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
        writable: true,
      });

      await openWith();

      await user.click(await screen.findByRole('button', { name: /copy board link/i }));

      await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
      expect(await screen.findByText(/link copied to clipboard/i)).toBeInTheDocument();

      // The success banner auto-dismisses after 3s.
      vi.advanceTimersByTime(3001);
      await Promise.resolve();
      await vi.waitFor(() =>
        expect(screen.queryByText(/link copied to clipboard/i)).not.toBeInTheDocument(),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('surfaces an error when the clipboard API rejects', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });

    await openWith();

    await user.click(await screen.findByRole('button', { name: /copy board link/i }));

    expect(await screen.findByText(/could not copy link/i)).toBeInTheDocument();
  });

  it('shows an error when removing a collaborator fails', async () => {
    const user = userEvent.setup();
    const removeCollaborator = vi.fn().mockRejectedValue(new Error('offline'));
    await openWith({
      collaborators: [
        fakeCollaborator({ id: 'u1', name: 'Owner', isOwner: true }),
        fakeCollaborator({ id: 'u2', name: 'Guest', isOwner: false }),
      ],
      boardService: { removeCollaborator },
    });

    await user.click(await screen.findByRole('button', { name: /remove guest/i }));

    expect(await screen.findByText(/offline/i)).toBeInTheDocument();
  });

  it('clears any pending success timer when a new success arrives', async () => {
    vi.useFakeTimers();
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
        writable: true,
      });

      await openWith();

      // First success starts the 3s timer.
      await user.click(await screen.findByRole('button', { name: /copy board link/i }));
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));

      vi.advanceTimersByTime(1500);
      // Second success clears the first timer and starts a fresh one.
      await user.click(screen.getByRole('button', { name: /copy board link/i }));
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));

      // 1500ms later — first timer would have expired — success is still visible.
      vi.advanceTimersByTime(1500);
      await Promise.resolve();
      expect(screen.getByText(/link copied to clipboard/i)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('persists the chosen archival lists, as the signed-in person, when a list is selected in the field', async () => {
    const user = userEvent.setup();
    const lists = [fakeList('list-1', 'Complete')];
    const { boardService } = await openWith({ lists });

    // Open the archival-lists select and pick a list — this drives the field's
    // (selectedListIdsChange) output through the dialog's template binding.
    await user.click(screen.getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: /complete/i }));

    await waitFor(() =>
      expect(boardService.setArchivalLists).toHaveBeenCalledWith('board-1', ['list-1'], {
        userId: 'u1',
        lists,
      }),
    );
  });

  it('surfaces the error message when saving archival lists fails', async () => {
    const { fixture } = await openWith({
      boardService: { setArchivalLists: vi.fn().mockRejectedValue(new Error('save failed')) },
    });
    const dialog = fixture.componentInstance as unknown as {
      onArchivalListIdsChange(ids: string[]): Promise<void>;
    };

    await dialog.onArchivalListIdsChange(['list-1']);
    fixture.detectChanges();

    expect(await screen.findByText(/save failed/i)).toBeInTheDocument();
  });

  it('falls back to a generic message when the archival save rejects with a non-Error', async () => {
    const { fixture } = await openWith({
      boardService: { setArchivalLists: vi.fn().mockRejectedValue('boom') },
    });
    const dialog = fixture.componentInstance as unknown as {
      onArchivalListIdsChange(ids: string[]): Promise<void>;
    };

    await dialog.onArchivalListIdsChange(['list-1']);
    fixture.detectChanges();

    expect(await screen.findByText(/failed to update archived lists/i)).toBeInTheDocument();
  });
});

describe('BoardSettingsDialog in an organization', () => {
  const olive = person('olive', 'Olive Owner', 'owner');
  const mo = person('mo', 'Mo Member', 'member');
  const ada = person('ada', 'Ada Admin', 'admin');
  const owner = fakeCollaborator({ id: 'olive', name: 'Olive Owner', isOwner: true });

  const inAcme = (opts: Parameters<typeof openWith>[0] = {}) =>
    openWith({
      collaborators: [owner],
      organization: acme,
      organizationStore: fakeOrganizationStore({ role: 'member', members: [olive, mo, ada] }),
      ...opts,
    });

  it('opens the board to the whole organization, and keeps it to its people again', async () => {
    const user = userEvent.setup();
    const { boardService } = await inAcme();

    const open = await screen.findByRole('switch', { name: 'Everyone in Acme can open it' });
    expect(open).toHaveAttribute('aria-checked', 'false');
    expect(open).toHaveAccessibleDescription("Only the people it's shared with can open it.");

    await user.click(open);
    expect(boardService.setVisibility).toHaveBeenCalledWith('board-1', 'organization');
    await waitFor(() => expect(open).toHaveAttribute('aria-checked', 'true'));
    expect(open).toHaveAccessibleDescription(
      'Anyone in Acme can open this board, work on it and be given its tasks.',
    );

    await user.click(open);
    expect(boardService.setVisibility).toHaveBeenLastCalledWith('board-1', 'private');
  });

  it('starts from the board being open, and puts the switch back if a change fails', async () => {
    const user = userEvent.setup();
    await inAcme({
      visibility: 'organization',
      boardService: { setVisibility: vi.fn().mockRejectedValue(new Error('offline')) },
    });

    const open = await screen.findByRole('switch', { name: 'Everyone in Acme can open it' });
    expect(open).toHaveAttribute('aria-checked', 'true');
    await user.click(open);

    expect(
      await screen.findByText("Couldn't change who can open the board. Please try again."),
    ).toBeInTheDocument();
    expect(open).toHaveAttribute('aria-checked', 'true');
  });

  it('shares the board with someone picked from the organization', async () => {
    const user = userEvent.setup();
    const { boardService } = await inAcme();

    const share = screen.getByRole('button', { name: 'Share' });
    expect(share).toBeDisabled();
    await user.click(screen.getByRole('combobox', { name: 'Someone from Acme to share it with' }));
    expect(screen.queryByRole('option', { name: 'Olive Owner' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('option').map((option) => option.textContent?.trim())).toEqual([
      'Ada Admin',
      'Mo Member',
    ]);
    await user.click(screen.getByRole('option', { name: 'Mo Member' }));
    await user.click(share);

    expect(boardService.shareBoard).toHaveBeenCalledWith('board-1', 'mo');
    expect(await screen.findByText('Shared with Mo Member')).toBeInTheDocument();
  });

  it('says when sharing with them fails', async () => {
    const user = userEvent.setup();
    await inAcme({ boardService: { shareBoard: vi.fn().mockRejectedValue(new Error('offline')) } });

    await user.click(screen.getByRole('combobox', { name: 'Someone from Acme to share it with' }));
    await user.click(await screen.findByRole('option', { name: 'Mo Member' }));
    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(
      await screen.findByText("Couldn't share the board with Mo Member. Please try again."),
    ).toBeInTheDocument();
  });

  it('names no one for someone who is no longer among those who can be added', async () => {
    const { fixture } = await inAcme();
    const name = (fixture.componentInstance as unknown as { memberName(id: string): string })
      .memberName;

    expect(name('mo')).toBe('Mo Member');
    expect(name('olive')).toBe('');
  });

  it('offers no one to pick once everyone in it has the board', async () => {
    await inAcme({
      organizationStore: fakeOrganizationStore({ role: 'member', members: [olive] }),
    });

    expect(
      screen.getByRole('switch', { name: 'Everyone in Acme can open it' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /Someone from Acme/ })).not.toBeInTheDocument();
  });

  it('shares by address with someone from outside, saying so, when the role may add them', async () => {
    const user = userEvent.setup();
    const { boardService } = await inAcme({
      userService: { findUserIdByEmail: vi.fn().mockResolvedValue('gil') },
    });

    await user.type(screen.getByLabelText('Invite by email'), 'gil@example.com');
    await user.click(screen.getByRole('button', { name: /invite/i }));

    expect(
      await screen.findByText('Shared with gil@example.com, from outside Acme'),
    ).toBeInTheDocument();
    expect(boardService.shareBoard).toHaveBeenCalledWith('board-1', 'gil');
  });

  it("refuses someone from outside when the role can't add them, but not someone inside", async () => {
    const user = userEvent.setup();
    const insiders = customRole('r-insiders', 'Insiders', ['rooms.book']);
    const findUserIdByEmail = vi.fn().mockResolvedValue('gil');
    const { boardService } = await inAcme({
      userService: { findUserIdByEmail },
      organizationStore: fakeOrganizationStore({
        role: 'r-insiders',
        customRoles: [insiders],
        members: [olive, mo],
      }),
    });

    await user.type(screen.getByLabelText('Invite by email'), 'gil@example.com');
    await user.click(screen.getByRole('button', { name: /invite/i }));
    expect(
      await screen.findByText(
        "gil@example.com isn't in Acme, and your role can't add people from outside it.",
      ),
    ).toBeInTheDocument();
    expect(boardService.shareBoard).not.toHaveBeenCalled();

    findUserIdByEmail.mockResolvedValue('mo');
    await user.clear(screen.getByLabelText('Invite by email'));
    await user.type(screen.getByLabelText('Invite by email'), 'mo@example.com');
    await user.click(screen.getByRole('button', { name: /invite/i }));
    expect(await screen.findByText('Invitation sent to mo@example.com')).toBeInTheDocument();
    expect(boardService.shareBoard).toHaveBeenCalledWith('board-1', 'mo');
  });

  it('only explains itself to someone who opens the board through the organization', async () => {
    await inAcme({
      canManage: false,
      collaborators: [owner, fakeCollaborator({ id: 'mo', name: 'Mo Member', isOwner: false })],
    });

    expect(
      screen.getByText(/You can open this board because it's open to everyone in Acme/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Invite by email')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Archived lists')).not.toBeInTheDocument();
    expect(screen.getByText('Mo Member')).toBeInTheDocument();
  });

  it('names no organization it can tell, outside the one being worked in', async () => {
    await openWith({ canManage: false });

    expect(screen.getByText(/open to everyone in\s+its organization/)).toBeInTheDocument();
  });
});
