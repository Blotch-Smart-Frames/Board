import { render, screen, waitFor } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import {
  BUILT_IN_ROLE_INFO,
  type OrganizationRole,
  type OrgPermission,
} from '../../../shared/types/board';
import { RoleEditorDialog } from './role-editor-dialog';

const everything = new Set(BUILT_IN_ROLE_INFO.admin.permissions);
const guests = {
  id: 'r-guests',
  name: 'Guests',
  permissions: ['rooms.book'],
} as OrganizationRole;

async function open(
  role: OrganizationRole | null = null,
  grantable: ReadonlySet<OrgPermission> = everything,
) {
  const saveHandler = vi.fn().mockResolvedValue(undefined);
  const view = await render(RoleEditorDialog, {
    inputs: { grantable, takenNames: ['Owner', 'Admin', 'Guests'], saveHandler },
  });
  view.fixture.componentInstance.open(role);
  view.fixture.detectChanges();
  await view.fixture.whenStable();
  return { ...view, saveHandler };
}

const checkbox = (label: string) => screen.getByRole('checkbox', { name: label });

describe('RoleEditorDialog', () => {
  it('makes a role from the permissions ticked, listed in their usual order', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    expect(await screen.findByRole('heading', { name: 'New role' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Name'), '  Contractors ');
    await user.click(checkbox('Book rooms'));
    await user.click(checkbox('Create boards'));
    await user.click(checkbox('Manage rooms'));
    await user.click(checkbox('Manage rooms'));
    await user.click(screen.getByRole('button', { name: 'Create role' }));

    expect(saveHandler).toHaveBeenCalledWith(
      { name: 'Contractors', permissions: ['boards.create', 'rooms.book'] },
      null,
    );
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'New role' })).not.toBeInTheDocument(),
    );
  });

  it('edits a role, which may keep its own name', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open(guests);

    expect(await screen.findByRole('heading', { name: 'Edit role' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Guests');
    expect(checkbox('Book rooms')).toHaveAttribute('aria-checked', 'true');
    await user.click(checkbox('Create boards'));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(saveHandler).toHaveBeenCalledWith(
      { name: 'Guests', permissions: ['boards.create', 'rooms.book'] },
      guests,
    );
  });

  it("refuses another role's name, whatever its case", async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    await user.type(screen.getByLabelText('Name'), 'admin');

    expect(screen.getByText('Another role has this name')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create role' })).toBeDisabled();
    expect(saveHandler).not.toHaveBeenCalled();
  });

  it('refuses a name of nothing but spaces', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    await user.type(screen.getByLabelText('Name'), '   {Enter}');

    expect(saveHandler).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent('A name is required.');
  });

  it("can't give a permission the person doesn't have", async () => {
    await open(null, new Set<OrgPermission>(['rooms.book', 'roles.manage']));

    expect(checkbox('Book rooms')).not.toBeDisabled();
    expect(checkbox('Manage offices')).toBeDisabled();
    expect(checkbox('Manage offices')).toHaveAccessibleDescription(
      /Create, set up and delete offices.*You don't have this permission\./,
    );
    expect(checkbox('Book rooms')).toHaveAccessibleDescription(
      'Book meeting rooms in any of the offices.',
    );
  });

  it('stays open and says so when saving fails, and closes on Cancel', async () => {
    const user = userEvent.setup();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { saveHandler } = await open();
    saveHandler.mockRejectedValueOnce(new Error('permission-denied'));

    await user.type(screen.getByLabelText('Name'), 'Contractors');
    await user.click(screen.getByRole('button', { name: 'Create role' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'New role' })).not.toBeInTheDocument(),
    );
  });
});
