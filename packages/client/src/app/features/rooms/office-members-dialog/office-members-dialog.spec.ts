import { render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { OfficeMembersDialog } from './office-members-dialog';
import type { OfficeRole } from '../../../shared/types/board';
import type { OfficeMember } from '../data/office.store';

const members: OfficeMember[] = [
  { id: 'owner', name: 'Olive', email: 'olive@example.com', photoURL: null, role: 'owner' },
  { id: 'admin', name: 'Ada', email: 'ada@example.com', photoURL: null, role: 'admin' },
  { id: 'member', name: 'Bea', email: 'bea@example.com', photoURL: null, role: 'member' },
];

async function open(role: OfficeRole | null, currentUserId: string | null = role) {
  const handlers = {
    inviteHandler: vi.fn().mockResolvedValue('Added new@example.com to the office'),
    removeHandler: vi.fn().mockResolvedValue(undefined),
    setAdminHandler: vi.fn().mockResolvedValue(undefined),
  };
  const view = await render(OfficeMembersDialog, {
    inputs: { members, role, currentUserId, ...handlers },
  });
  view.fixture.componentInstance.open();
  view.fixture.detectChanges();
  await view.fixture.whenStable();
  await screen.findByRole('heading', { name: 'Members' });
  return { ...view, ...handlers };
}

function row(name: string) {
  return screen.getByText(name).closest('li') as HTMLElement;
}

describe('OfficeMembersDialog', () => {
  afterEach(() => vi.useRealTimers());

  it('lists everyone with their role', async () => {
    await open('member');

    expect(within(row('Olive')).getByText('Owner')).toBeInTheDocument();
    expect(within(row('Ada')).getByText('Admin')).toBeInTheDocument();
    expect(within(row('Bea')).queryByText('Member')).not.toBeInTheDocument();
  });

  it('gives members a read-only list', async () => {
    await open('member');

    expect(screen.queryByLabelText('Invite by email')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/admins can also manage/i)).not.toBeInTheDocument();
  });

  it('lets the owner promote, demote and remove anyone but themselves', async () => {
    const user = userEvent.setup();
    const { setAdminHandler, removeHandler } = await open('owner');

    expect(screen.queryByRole('button', { name: /olive/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Make admin: Bea' }));
    await user.click(screen.getByRole('button', { name: 'Remove admin role from Ada' }));
    await user.click(screen.getByRole('button', { name: 'Remove Ada from the office' }));

    expect(setAdminHandler).toHaveBeenCalledWith('member', true);
    expect(setAdminHandler).toHaveBeenCalledWith('admin', false);
    expect(removeHandler).toHaveBeenCalledWith('admin');
  });

  it('lets an admin remove members, but not admins, the owner or themselves', async () => {
    const user = userEvent.setup();
    const { removeHandler } = await open('admin');

    expect(screen.queryByRole('button', { name: /make admin/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Remove Ada from the office' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Remove Olive from the office' }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove Bea from the office' }));

    expect(removeHandler).toHaveBeenCalledWith('member');
  });

  it("offers no actions to someone who isn't in the office", async () => {
    await open(null, null);

    expect(screen.queryByRole('button', { name: /remove/i })).not.toBeInTheDocument();
  });

  it('shows a spinner on the row being changed', async () => {
    const user = userEvent.setup();
    const { removeHandler } = await open('owner');
    let finish!: () => void;
    removeHandler.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));

    await user.click(screen.getByRole('button', { name: 'Remove Bea from the office' }));
    expect(within(row('Bea')).queryByRole('button')).not.toBeInTheDocument();

    finish();
    await waitFor(() =>
      expect(
        within(row('Bea')).getByRole('button', { name: 'Make admin: Bea' }),
      ).toBeInTheDocument(),
    );
  });

  it('keeps each row busy until its own change finishes', async () => {
    const user = userEvent.setup();
    const { removeHandler, setAdminHandler } = await open('owner');
    let finishRemove!: () => void;
    let finishPromote!: () => void;
    removeHandler.mockReturnValue(new Promise<void>((resolve) => (finishRemove = resolve)));
    setAdminHandler.mockReturnValue(new Promise<void>((resolve) => (finishPromote = resolve)));

    await user.click(screen.getByRole('button', { name: 'Remove Bea from the office' }));
    await user.click(screen.getByRole('button', { name: 'Remove admin role from Ada' }));
    expect(within(row('Bea')).queryByRole('button')).not.toBeInTheDocument();
    expect(within(row('Ada')).queryByRole('button')).not.toBeInTheDocument();

    finishPromote();
    await waitFor(() =>
      expect(
        within(row('Ada')).getByRole('button', { name: 'Remove admin role from Ada' }),
      ).toBeInTheDocument(),
    );
    expect(within(row('Bea')).queryByRole('button')).not.toBeInTheDocument();

    finishRemove();
    await waitFor(() =>
      expect(
        within(row('Bea')).getByRole('button', { name: 'Make admin: Bea' }),
      ).toBeInTheDocument(),
    );
  });

  it('reports a failed change', async () => {
    const user = userEvent.setup();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { removeHandler } = await open('owner');
    removeHandler.mockRejectedValue(new Error('denied'));

    await user.click(screen.getByRole('button', { name: 'Remove Bea from the office' }));

    expect(await screen.findByText("Couldn't update Bea. Please try again.")).toBeInTheDocument();
    consoleError.mockRestore();
  });

  it('invites by email and briefly confirms it', async () => {
    const user = userEvent.setup();
    const { inviteHandler } = await open('admin');

    await user.type(screen.getByLabelText('Invite by email'), 'new@example.com');
    await user.click(screen.getByRole('button', { name: /invite/i }));

    expect(inviteHandler).toHaveBeenCalledWith('new@example.com');
    expect(await screen.findByText('Added new@example.com to the office')).toBeInTheDocument();
  });

  it('clears the confirmation after a few seconds', async () => {
    vi.useFakeTimers();
    const { fixture } = await open('admin');
    const dialog = fixture.componentInstance as unknown as { showSuccess(message: string): void };

    dialog.showSuccess('First');
    dialog.showSuccess('Second');
    fixture.detectChanges();
    expect(screen.getByText('Second')).toBeInTheDocument();

    vi.advanceTimersByTime(3000);
    fixture.detectChanges();
    expect(screen.queryByText('Second')).not.toBeInTheDocument();
  });

  it('shows an invite error', async () => {
    const user = userEvent.setup();
    const { inviteHandler } = await open('admin');
    inviteHandler.mockRejectedValue(new Error('No Board user found with email: x@example.com'));

    await user.type(screen.getByLabelText('Invite by email'), 'x@example.com');
    await user.click(screen.getByRole('button', { name: /invite/i }));

    expect(
      await screen.findByText('No Board user found with email: x@example.com'),
    ).toBeInTheDocument();
  });

  it('closes with Done or Escape in the invite field', async () => {
    const user = userEvent.setup();
    await open('admin');

    await user.type(screen.getByLabelText('Invite by email'), '{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Members' })).not.toBeInTheDocument(),
    );
  });

  it('closes with Done', async () => {
    const user = userEvent.setup();
    await open('member');

    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Members' })).not.toBeInTheDocument(),
    );
  });
});
