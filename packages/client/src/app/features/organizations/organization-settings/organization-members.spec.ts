import { toast } from '@spartan-ng/brain/sonner';
import { render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { OrganizationStore } from '../../../core/organization/organization.store';
import { OrganizationService } from '../../../core/services/organization.service';
import { UserService } from '../../../core/services/user.service';
import {
  customRole,
  fakeOrganizationStore,
  invite,
  person,
  type FakeOrganizationStore,
} from '../../../../testing/fake-organization-store';
import { OrganizationMembers } from './organization-members';

vi.mock('@spartan-ng/brain/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

/** Can add and remove people and change roles, but manage no meeting rooms. */
const people = customRole('r-people', 'People', [
  'members.add',
  'members.remove',
  'roles.assign',
  'boards.create',
  'people.addExternal',
  'rooms.book',
]);
const guests = customRole('r-guests', 'Guests', ['rooms.book']);
const roles = [guests, people];

const olive = person('olive', 'Olive Owner', 'owner');
const ada = person('ada', 'Ada Admin', 'admin');
const rita = person('rita', 'Rita Rooms', 'roomManager');
const mo = person('mo', 'Mo Member', 'member');
const pat = person('pat', 'Pat People', 'r-people', roles);
const gus = person('gus', 'Gus Guest', 'r-guests', roles);

async function setup(store: FakeOrganizationStore, foundId: string | null = null) {
  const service = {
    addMember: vi.fn().mockResolvedValue(undefined),
    invite: vi.fn().mockResolvedValue(undefined),
    setRole: vi.fn().mockResolvedValue(undefined),
    removeMember: vi.fn().mockResolvedValue(undefined),
    deleteInvite: vi.fn().mockResolvedValue(undefined),
  };
  const users = { findUserIdByEmail: vi.fn().mockResolvedValue(foundId) };
  const view = await render(OrganizationMembers, {
    providers: [
      { provide: OrganizationStore, useValue: store },
      { provide: OrganizationService, useValue: service },
      { provide: UserService, useValue: users },
    ],
  });
  return { ...view, service, users };
}

const row = (name: string) =>
  within(screen.getByRole('list', { name: 'Members' }))
    .getByText(name)
    .closest('li') as HTMLElement;

async function chooseRole(user: ReturnType<typeof userEvent.setup>, label: string, role: string) {
  await user.click(screen.getByRole('combobox', { name: label }));
  await user.click(await screen.findByRole('option', { name: role }));
}

describe('OrganizationMembers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  describe('adding people', () => {
    it('adds someone who has used Board straight away, as a member unless told otherwise', async () => {
      const user = userEvent.setup();
      const { service, users } = await setup(
        fakeOrganizationStore({ members: [olive, mo], customRoles: roles }),
        'newbie',
      );

      expect(screen.getByRole('combobox', { name: 'Role for the person added' })).toHaveTextContent(
        'Member',
      );
      await user.type(screen.getByLabelText('Email address to add'), ' New@Example.com ');
      await chooseRole(user, 'Role for the person added', 'Room manager');
      await user.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() =>
        expect(service.addMember).toHaveBeenCalledWith('acme', 'newbie', 'roomManager', 'olive'),
      );
      expect(users.findUserIdByEmail).toHaveBeenCalledWith('new@example.com');
      expect(toast.success).toHaveBeenCalledWith('Added new@example.com as Room manager.');
      expect(screen.getByLabelText('Email address to add')).toHaveValue('');
    });

    it('keeps the next address typed in while the last one saves', async () => {
      const user = userEvent.setup();
      const { service } = await setup(fakeOrganizationStore({ members: [olive] }), 'newbie');
      let saved!: () => void;
      service.addMember.mockReturnValue(new Promise<void>((resolve) => (saved = resolve)));

      const field = screen.getByLabelText('Email address to add');
      await user.type(field, 'first@example.com');
      await user.click(screen.getByRole('button', { name: 'Add' }));
      await waitFor(() => expect(service.addMember).toHaveBeenCalled());
      await user.clear(field);
      await user.type(field, 'second@example.com');
      saved();

      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith('Added first@example.com as Member.'),
      );
      expect(field).toHaveValue('second@example.com');
    });

    it('invites an address no one has signed in to Board with', async () => {
      const user = userEvent.setup();
      const { service } = await setup(fakeOrganizationStore({ customRoles: roles }));

      await user.type(screen.getByLabelText('Email address to add'), 'later@example.com');
      await chooseRole(user, 'Role for the person added', 'Guests');
      await user.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() =>
        expect(service.invite).toHaveBeenCalledWith(
          'acme',
          'later@example.com',
          'r-guests',
          'olive',
        ),
      );
      expect(toast.success).toHaveBeenCalledWith(
        "Invited later@example.com. They'll join as Guests when they first sign in.",
      );
    });

    it('turns away someone already in, or already invited', async () => {
      const user = userEvent.setup();
      const { service, users } = await setup(
        fakeOrganizationStore({
          members: [olive, mo],
          invites: [invite('soon@example.com', 'member', 'olive')],
        }),
        'mo',
      );
      const address = screen.getByLabelText('Email address to add');

      await user.type(address, 'MO@example.com{Enter}');
      expect(toast.error).toHaveBeenLastCalledWith('mo@example.com is already in Acme.');

      await user.clear(address);
      await user.type(address, 'soon@example.com{Enter}');
      expect(toast.error).toHaveBeenLastCalledWith('soon@example.com has already been invited.');

      // An address their profile doesn't show, which finds them all the same.
      await user.clear(address);
      await user.type(address, 'mo.other@example.com{Enter}');
      await waitFor(() =>
        expect(toast.error).toHaveBeenLastCalledWith('mo.other@example.com is already in Acme.'),
      );

      expect(users.findUserIdByEmail).toHaveBeenCalledTimes(1);
      expect(service.addMember).not.toHaveBeenCalled();
      expect(service.invite).not.toHaveBeenCalled();
    });

    it('says when adding fails', async () => {
      const user = userEvent.setup();
      const { service } = await setup(fakeOrganizationStore());
      service.invite.mockRejectedValueOnce(new Error('permission-denied'));

      await user.type(screen.getByLabelText('Email address to add'), 'later@example.com{Enter}');

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          "Couldn't add later@example.com. Please try again.",
        ),
      );
      expect(screen.getByLabelText('Email address to add')).toHaveValue('later@example.com');
    });

    it('adds nothing with no organization or once signed out', async () => {
      const user = userEvent.setup();
      const store = fakeOrganizationStore();
      const { users, fixture } = await setup(store);

      await user.type(screen.getByLabelText('Email address to add'), 'later@example.com');
      store.userId.set(null);
      fixture.detectChanges();
      await user.click(screen.getByRole('button', { name: 'Add' }));

      expect(users.findUserIdByEmail).not.toHaveBeenCalled();
    });

    it("offers only roles within the person's own permissions, theirs included", async () => {
      const user = userEvent.setup();
      await setup(
        fakeOrganizationStore({ me: 'pat', role: 'r-people', customRoles: roles, members: [pat] }),
      );

      await user.click(screen.getByRole('combobox', { name: 'Role for the person added' }));
      const options = await screen.findAllByRole('option');
      // Not an admin's or a room manager's, which can do what they can't.
      expect(options.map((option) => option.textContent?.trim())).toEqual([
        'Member',
        'Guests',
        'People',
      ]);
    });

    it('starts with the first role the person can give, when they cannot give a member', async () => {
      // Holds only what Guests holds, so a member's boards permissions are out of reach.
      const lister = customRole('r-lister', 'Lister', ['members.add', 'rooms.book']);
      await setup(fakeOrganizationStore({ role: 'r-lister', customRoles: [guests, lister] }));

      expect(screen.getByRole('combobox', { name: 'Role for the person added' })).toHaveTextContent(
        'Guests',
      );
    });

    it('is not offered to people whose role cannot add anyone', async () => {
      await setup(fakeOrganizationStore({ me: 'mo', role: 'member', members: [olive, mo] }));

      expect(screen.queryByLabelText('Email address to add')).not.toBeInTheDocument();
    });
  });

  describe('the members', () => {
    it('lists everyone, marking the person, with controls only where they may use them', async () => {
      await setup(
        fakeOrganizationStore({
          me: 'pat',
          role: 'r-people',
          customRoles: roles,
          members: [olive, ada, rita, mo, pat, gus],
        }),
      );

      expect(screen.getByText('6 people in Acme.')).toBeInTheDocument();
      expect(within(row('Pat People')).getByText('(you)')).toBeInTheDocument();
      // The owner, someone stronger and the person themselves only show their role.
      for (const [name, role] of [
        ['Olive Owner', 'Owner'],
        ['Ada Admin', 'Admin'],
        ['Rita Rooms', 'Room manager'],
        ['Pat People', 'People'],
      ]) {
        expect(within(row(name!)).getByText(role!)).toBeInTheDocument();
        expect(within(row(name!)).queryByRole('combobox')).not.toBeInTheDocument();
        expect(within(row(name!)).queryByRole('button')).not.toBeInTheDocument();
      }
      for (const name of ['Mo Member', 'Gus Guest']) {
        expect(
          within(row(name)).getByRole('combobox', { name: `Role for ${name}` }),
        ).toBeInTheDocument();
        expect(
          within(row(name)).getByRole('button', { name: `Remove ${name} from the organization` }),
        ).toBeInTheDocument();
      }
    });

    it('counts one person as a person', async () => {
      await setup(fakeOrganizationStore({ members: [olive] }));

      expect(screen.getByText('1 person in Acme.')).toBeInTheDocument();
    });

    it('changes a role, and leaves it when the same one is chosen again', async () => {
      const user = userEvent.setup();
      const { service } = await setup(fakeOrganizationStore({ members: [olive, mo] }));

      await chooseRole(user, 'Role for Mo Member', 'Admin');
      await waitFor(() => expect(service.setRole).toHaveBeenCalledWith('acme', 'mo', 'admin'));

      await chooseRole(user, 'Role for Mo Member', 'Member');
      expect(service.setRole).toHaveBeenCalledTimes(1);
    });

    it('removes someone, waiting on their row alone', async () => {
      const user = userEvent.setup();
      let finish!: () => void;
      const { service } = await setup(fakeOrganizationStore({ members: [olive, ada, mo] }));
      service.removeMember.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));

      await user.click(
        screen.getByRole('button', { name: 'Remove Mo Member from the organization' }),
      );

      expect(service.removeMember).toHaveBeenCalledWith('acme', 'mo');
      expect(
        within(row('Mo Member')).queryByRole('button', { name: /remove/i }),
      ).not.toBeInTheDocument();
      expect(within(row('Ada Admin')).getByRole('button', { name: /remove/i })).toBeInTheDocument();
      finish();
      await waitFor(() =>
        expect(within(row('Mo Member')).getByRole('button', { name: /remove/i })).toBeVisible(),
      );
    });

    it('says when a change fails', async () => {
      const user = userEvent.setup();
      const { service } = await setup(fakeOrganizationStore({ members: [olive, mo] }));
      service.removeMember.mockRejectedValueOnce(new Error('permission-denied'));
      service.setRole.mockRejectedValueOnce(new Error('permission-denied'));

      await user.click(
        screen.getByRole('button', { name: 'Remove Mo Member from the organization' }),
      );
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("Couldn't remove Mo Member. Please try again."),
      );

      await chooseRole(user, 'Role for Mo Member', 'Admin');
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          "Couldn't change Mo Member's role. Please try again.",
        ),
      );
    });

    it('shows placeholders while the members load', async () => {
      const store = fakeOrganizationStore();
      store.membersLoaded.set(false);
      await setup(store);

      expect(screen.getByRole('list', { name: 'Loading members' })).toBeInTheDocument();
      expect(screen.queryByRole('list', { name: 'Members' })).not.toBeInTheDocument();
    });
  });

  describe('invitations', () => {
    it('lists them with who sent them, and cancels one', async () => {
      const user = userEvent.setup();
      const { service } = await setup(
        fakeOrganizationStore({
          members: [olive],
          invites: [
            invite('al@example.com', 'roomManager', 'olive'),
            invite('zoe@example.com', 'member', 'gone'),
          ],
        }),
      );

      const invited = screen.getByRole('list', { name: 'Invited' });
      expect(within(invited).getByText('Invited by Olive Owner')).toBeInTheDocument();
      expect(within(invited).getByText('Invited by someone who has left')).toBeInTheDocument();
      expect(within(invited).getByText('Room manager')).toBeInTheDocument();

      await user.click(
        screen.getByRole('button', { name: 'Cancel the invitation to al@example.com' }),
      );

      expect(service.deleteInvite).toHaveBeenCalledWith('acme', 'al@example.com');
    });

    it('shows them without controls to someone who cannot add people', async () => {
      await setup(
        fakeOrganizationStore({
          me: 'mo',
          role: 'member',
          members: [olive, mo],
          invites: [invite('al@example.com', 'member', 'olive')],
        }),
      );

      expect(screen.getByText('al@example.com')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /cancel the invitation/i }),
      ).not.toBeInTheDocument();
    });

    it('shows no section while there are none, or while they load', async () => {
      const store = fakeOrganizationStore({ invites: [] });
      const { fixture } = await setup(store);
      expect(screen.queryByRole('list', { name: 'Invited' })).not.toBeInTheDocument();

      store.invites.set(undefined);
      fixture.detectChanges();
      expect(screen.queryByRole('list', { name: 'Invited' })).not.toBeInTheDocument();
    });
  });

  it('changes nothing with no organization', async () => {
    const store = fakeOrganizationStore({ members: [olive, mo], invites: [] });
    const { service, fixture } = await setup(store);
    const members = fixture.componentInstance as unknown as {
      changeRole(person: unknown, role: string): Promise<void>;
      remove(person: unknown): Promise<void>;
      cancelInvite(invite: unknown): Promise<void>;
    };

    store.currentOrg.set(null);
    await members.changeRole(mo, 'admin');
    await members.remove(mo);
    await members.cancelInvite(invite('al@example.com', 'member', 'olive'));

    expect(service.setRole).not.toHaveBeenCalled();
    expect(service.removeMember).not.toHaveBeenCalled();
    expect(service.deleteInvite).not.toHaveBeenCalled();
  });
});
