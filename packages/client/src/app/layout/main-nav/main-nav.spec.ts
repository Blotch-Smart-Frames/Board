import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { AuthStore } from '../../core/auth/auth.store';
import { OrganizationStore } from '../../core/organization/organization.store';
import { OrganizationSwitcher } from '../../core/organization/organization-switcher';
import { OrganizationService } from '../../core/services/organization.service';
import type { Organization } from '../../shared/types/board';
import { MainNav } from './main-nav';

type FakeUser = {
  uid: string;
  displayName?: string | null;
  email?: string | null;
  photoURL?: string | null;
};

const organization = (id: string, name: string, color = '#6366f1') =>
  ({ id, name, color, ownerId: 'u1' }) as Organization;

const acme = organization('acme', 'Acme', '#ef4444');
const globe = organization('globe', 'Globe', '#22c55e');

function setup(
  user: FakeUser | null,
  { orgs = [] as Organization[], current = null as string | null } = {},
) {
  const logout = vi.fn().mockResolvedValue(undefined);
  const userSignal = signal(user);
  const currentOrgId = signal(current);
  const organizations = signal<Organization[] | undefined>(orgs);
  const switcher = {
    switching: signal(false),
    switchTo: vi.fn().mockResolvedValue(undefined),
    switchToWhenJoined: vi.fn().mockResolvedValue(undefined),
  };
  const organizationService = { createOrganization: vi.fn().mockResolvedValue('fresh') };
  return {
    logout,
    user: userSignal,
    switcher,
    organizations,
    organizationService,
    providers: [
      provideRouter([]),
      { provide: AuthStore, useValue: { user: userSignal, logout } },
      {
        provide: OrganizationStore,
        useValue: {
          organizations,
          currentOrgId,
          currentOrg: () => organizations()?.find((org) => org.id === currentOrgId()) ?? null,
        },
      },
      { provide: OrganizationSwitcher, useValue: switcher },
      { provide: OrganizationService, useValue: organizationService },
    ],
  };
}

const alice: FakeUser = {
  uid: 'u1',
  displayName: 'Alice',
  email: 'alice@example.com',
  photoURL: null,
};

describe('MainNav', () => {
  it('renders the primary navigation links', async () => {
    const { providers } = setup(null);
    await render(MainNav, { providers });

    expect(screen.getByRole('link', { name: /dashboard/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /agenda/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^board$/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /rooms/i })).toHaveAttribute('href', '/rooms');
  });

  it('does not render the account menu when the user is signed out', async () => {
    const { providers } = setup(null);
    await render(MainNav, { providers });

    expect(screen.queryByRole('button', { name: /account menu/i })).not.toBeInTheDocument();
  });

  it('renders the account menu when the user is signed in and signs the user out', async () => {
    const user = userEvent.setup();
    const { providers, logout } = setup(alice);
    await render(MainNav, { providers });

    await user.click(screen.getByRole('button', { name: /account menu/i }));

    expect(await screen.findByText('Alice')).toBeInTheDocument();
    expect(screen.getByText('alice@example.com')).toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: /sign out/i }));

    await waitFor(() => expect(logout).toHaveBeenCalled());
  });

  it('falls back to a generic label when the user has no display name or email', async () => {
    const user = userEvent.setup();
    const { providers } = setup({ uid: 'u1', displayName: null, email: null, photoURL: null });
    await render(MainNav, { providers });

    await user.click(screen.getByRole('button', { name: /account menu/i }));

    // Header falls back to "User" when displayName is missing.
    expect(await screen.findAllByText('User')).not.toHaveLength(0);
  });

  describe('organizations', () => {
    it('names the organization being worked in on the account button', async () => {
      const { providers } = setup(alice, { orgs: [acme, globe], current: 'globe' });
      await render(MainNav, { providers });

      expect(screen.getByRole('button', { name: 'Account menu, in Globe' })).toBeInTheDocument();
    });

    it('lists the organizations, ticking the current one, and switches to another', async () => {
      const user = userEvent.setup();
      const { providers, switcher } = setup(alice, { orgs: [acme, globe], current: 'acme' });
      await render(MainNav, { providers });

      await user.click(screen.getByRole('button', { name: /account menu/i }));
      const menu = await screen.findByRole('menu');
      expect(within(menu).getByText('Organizations')).toBeInTheDocument();
      expect(within(menu).getByRole('menuitemradio', { name: /acme/i })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      expect(within(menu).getByRole('menuitemradio', { name: /globe/i })).toHaveAttribute(
        'aria-checked',
        'false',
      );

      await user.click(within(menu).getByRole('menuitemradio', { name: /globe/i }));

      expect(switcher.switchTo).toHaveBeenCalledWith('globe');
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    });

    it('lists none while they load, and the menu stays plain without a current one', async () => {
      const user = userEvent.setup();
      const { providers, organizations } = setup(alice);
      organizations.set(undefined);
      await render(MainNav, { providers });

      expect(screen.getByRole('button', { name: 'Account menu' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /account menu/i }));
      const menu = await screen.findByRole('menu');
      expect(within(menu).queryAllByRole('menuitemradio')).toHaveLength(0);
      expect(within(menu).queryByRole('menuitem', { name: /organization settings/i })).toBeNull();
    });

    it("links to the current organization's settings", async () => {
      const user = userEvent.setup();
      const { providers } = setup(alice, { orgs: [acme], current: 'acme' });
      await render(MainNav, { providers });

      await user.click(screen.getByRole('button', { name: /account menu/i }));

      expect(
        await screen.findByRole('menuitem', { name: /organization settings/i }),
      ).toHaveAttribute('href', '/organization');
    });

    it('makes a new organization and switches to it', async () => {
      const user = userEvent.setup();
      const { providers, organizationService, switcher } = setup(alice, {
        orgs: [acme],
        current: 'acme',
      });
      await render(MainNav, { providers });

      await user.click(screen.getByRole('button', { name: /account menu/i }));
      await user.click(await screen.findByRole('menuitem', { name: /new organization/i }));
      await user.type(await screen.findByLabelText('Name'), 'Globe');
      await user.click(screen.getByRole('radio', { name: 'Green' }));
      await user.click(screen.getByRole('button', { name: 'Create' }));

      await waitFor(() =>
        expect(organizationService.createOrganization).toHaveBeenCalledWith(
          { name: 'Globe', color: '#22c55e' },
          'u1',
        ),
      );
      expect(switcher.switchToWhenJoined).toHaveBeenCalledWith('fresh');
    });

    it('makes none for someone who signed out while naming it', async () => {
      const user = userEvent.setup();
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { providers, organizationService, user: signedIn } = setup(alice);
      await render(MainNav, { providers });

      await user.click(screen.getByRole('button', { name: /account menu/i }));
      await user.click(await screen.findByRole('menuitem', { name: /new organization/i }));
      await user.type(await screen.findByLabelText('Name'), 'Globe');
      signedIn.set(null);
      await user.click(screen.getByRole('button', { name: 'Create' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
      expect(organizationService.createOrganization).not.toHaveBeenCalled();
      error.mockRestore();
    });
  });
});
