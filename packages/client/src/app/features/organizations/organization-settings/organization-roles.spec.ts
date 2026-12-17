import { toast } from '@spartan-ng/brain/sonner';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { OrganizationStore } from '../../../core/organization/organization.store';
import { OrganizationService } from '../../../core/services/organization.service';
import {
  customRole,
  fakeOrganizationStore,
  person,
  type FakeOrganizationStore,
} from '../../../../testing/fake-organization-store';
import { OrganizationRoles } from './organization-roles';

vi.mock('@spartan-ng/brain/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const guests = customRole('r-guests', 'Guests', ['rooms.book']);
const roomsTeam = customRole('r-rooms', 'Rooms team', ['rooms.manage', 'rooms.book']);
/** Manages roles, and books rooms, but changes no one's role. */
const roleMaker = customRole('r-maker', 'Role maker', ['roles.manage', 'rooms.book']);
const roles = [guests, roleMaker, roomsTeam];

const olive = person('olive', 'Olive Owner', 'owner');
const gus = person('gus', 'Gus Guest', 'r-guests', roles);
const gil = person('gil', 'Gil Guest', 'r-guests', roles);
const rory = person('rory', 'Rory Rooms', 'r-rooms', roles);

async function setup(store: FakeOrganizationStore) {
  const service = {
    createRole: vi.fn().mockResolvedValue('r-new'),
    updateRole: vi.fn().mockResolvedValue(undefined),
    deleteRole: vi.fn().mockResolvedValue(undefined),
  };
  const view = await render(OrganizationRoles, {
    providers: [
      { provide: OrganizationStore, useValue: store },
      { provide: OrganizationService, useValue: service },
    ],
  });
  return { ...view, service };
}

const roleRow = (name: string) =>
  within(screen.getByRole('list', { name: 'Custom roles' }))
    .getByText(name)
    .closest('li') as HTMLElement;

describe('OrganizationRoles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('sets out what every role can do', async () => {
    await setup(fakeOrganizationStore({ customRoles: [guests] }));

    const table = screen.getByRole('table');
    const headers = within(table.querySelector('thead')!)
      .getAllByRole('columnheader')
      .map((header) => header.textContent?.trim());
    expect(headers).toEqual(['Permission', 'Owner', 'Admin', 'Room manager', 'Member', 'Guests']);

    const bookRooms = within(table).getByRole('row', { name: /^Book rooms/ });
    expect(
      within(bookRooms)
        .getAllByRole('cell')
        .map((cell) => cell.textContent?.trim()),
    ).toEqual(['Yes', 'Yes', 'Yes', 'Yes', 'Yes']);
    const manageRooms = within(table).getByRole('row', { name: /^Manage rooms/ });
    expect(
      within(manageRooms)
        .getAllByRole('cell')
        .map((cell) => cell.textContent?.trim()),
    ).toEqual(['Yes', 'Yes', 'Yes', 'No', 'No']);
    expect(within(table).getByRole('columnheader', { name: 'Meeting rooms' })).toBeInTheDocument();
  });

  describe('custom roles', () => {
    it('lists them with how many permissions and holders each has', async () => {
      await setup(fakeOrganizationStore({ customRoles: roles, members: [olive, gus, gil, rory] }));

      expect(within(roleRow('Guests')).getByText(/1 permission · held by 2 people/)).toBeVisible();
      expect(
        within(roleRow('Rooms team')).getByText(/2 permissions · held by 1 person/),
      ).toBeVisible();
    });

    it('makes a new one, offering the names the others have as taken', async () => {
      const user = userEvent.setup();
      const { service } = await setup(fakeOrganizationStore({ customRoles: [guests] }));

      await user.click(screen.getByRole('button', { name: 'New role' }));
      await user.type(await screen.findByLabelText('Name'), 'Guests');
      expect(screen.getByText('Another role has this name')).toBeInTheDocument();
      await user.clear(screen.getByLabelText('Name'));
      await user.type(screen.getByLabelText('Name'), 'Visitors{Enter}');

      await waitFor(() =>
        expect(service.createRole).toHaveBeenCalledWith('acme', {
          name: 'Visitors',
          permissions: [],
        }),
      );
      expect(toast.success).toHaveBeenCalledWith('Made Visitors.');
    });

    it('edits one', async () => {
      const user = userEvent.setup();
      const { service } = await setup(fakeOrganizationStore({ customRoles: [guests] }));

      await user.click(screen.getByRole('button', { name: 'Edit Guests' }));
      const name = await screen.findByLabelText('Name');
      await user.clear(name);
      await user.type(name, 'Visitors{Enter}');

      await waitFor(() =>
        expect(service.updateRole).toHaveBeenCalledWith('acme', 'r-guests', {
          name: 'Visitors',
          permissions: ['rooms.book'],
        }),
      );
      expect(toast.success).toHaveBeenCalledWith('Saved Visitors.');
    });

    it('deletes one, making its holders members', async () => {
      const { service } = await setup(
        fakeOrganizationStore({ customRoles: roles, members: [olive, gus, gil, rory] }),
      );

      const remove = within(roleRow('Guests')).getByRole('button', {
        name: 'Hold to delete Guests',
      });
      expect(remove).toHaveAttribute('title', 'Its holders become members.');
      fireEvent.click(remove, { detail: 0 });

      await waitFor(() =>
        expect(service.deleteRole).toHaveBeenCalledWith('acme', 'r-guests', ['gus', 'gil']),
      );
      expect(toast.success).toHaveBeenCalledWith('Deleted Guests.');
      expect(
        within(roleRow('Rooms team')).getByRole('button', { name: /delete/i }),
      ).toHaveAttribute('title', 'The person who holds it becomes a member.');
      expect(
        within(roleRow('Role maker')).getByRole('button', { name: /delete/i }),
      ).toHaveAttribute('title', 'Nobody holds it.');
    });

    it('says when deleting fails', async () => {
      const { service } = await setup(fakeOrganizationStore({ customRoles: [guests] }));
      service.deleteRole.mockRejectedValueOnce(new Error('permission-denied'));

      fireEvent.click(screen.getByRole('button', { name: 'Hold to delete Guests' }), { detail: 0 });

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("Couldn't delete Guests. Please try again."),
      );
    });

    it('lets someone who manages roles change only those within their own permissions', async () => {
      await setup(
        fakeOrganizationStore({
          me: 'mia',
          role: 'r-maker',
          customRoles: roles,
          members: [olive, gus, rory, person('mia', 'Mia Maker', 'r-maker', roles)],
        }),
      );

      expect(screen.getByRole('button', { name: 'New role' })).toBeEnabled();
      // Rooms team can manage rooms, which a role maker can't.
      expect(
        within(roleRow('Rooms team')).queryByRole('button', { name: /edit/i }),
      ).not.toBeInTheDocument();
      expect(within(roleRow('Guests')).getByRole('button', { name: 'Edit Guests' })).toBeVisible();
      // Someone holds Guests, and only someone who can change roles can move them off it.
      const remove = within(roleRow('Guests')).getByRole('button', { name: /delete/i });
      expect(remove).toBeDisabled();
      expect(remove.getAttribute('title')).toMatch(/only someone who can change roles/);
    });

    it('offers no changes to people who cannot manage roles', async () => {
      await setup(fakeOrganizationStore({ me: 'mo', role: 'member', customRoles: [guests] }));

      expect(screen.queryByRole('button', { name: 'New role' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Edit Guests' })).not.toBeInTheDocument();
    });

    it('says there are none yet, suggesting one to people who can make it', async () => {
      const store = fakeOrganizationStore();
      const { fixture } = await setup(store);
      expect(screen.getByText(/none yet\. make one/i)).toBeInTheDocument();

      store.role.set('member');
      fixture.detectChanges();
      expect(screen.getByText('None yet.')).toBeInTheDocument();
    });

    it('makes no more than the limit', async () => {
      const many = Array.from({ length: 20 }, (_, i) => customRole(`r-${i}`, `Role ${i}`, []));
      await setup(fakeOrganizationStore({ customRoles: many }));

      expect(screen.getByRole('button', { name: 'New role' })).toBeDisabled();
    });

    it('changes nothing with no organization', async () => {
      const store = fakeOrganizationStore({ customRoles: [guests] });
      const { service, fixture } = await setup(store);
      const rolesTab = fixture.componentInstance as unknown as {
        saveRole(input: unknown, role: unknown): Promise<void>;
        deleteRole(role: unknown): Promise<void>;
      };

      store.currentOrg.set(null);
      await expect(rolesTab.saveRole({ name: 'X', permissions: [] }, null)).rejects.toThrow(
        'No organization',
      );
      await rolesTab.deleteRole(guests);

      expect(service.createRole).not.toHaveBeenCalled();
      expect(service.deleteRole).not.toHaveBeenCalled();
    });
  });
});
