import { provideRouter, Router } from '@angular/router';
import { toast } from '@spartan-ng/brain/sonner';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { OrganizationStore } from '../../../core/organization/organization.store';
import { OrganizationService } from '../../../core/services/organization.service';
import {
  fakeOrganizationStore,
  person,
  type FakeOrganizationStore,
} from '../../../../testing/fake-organization-store';
import { OrganizationGeneral } from './organization-general';

vi.mock('@spartan-ng/brain/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

/** Confirms a hold-to-confirm button as assistive tech does, with a click that has no press. */
function confirm(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }), { detail: 0 });
}

const olive = person('olive', 'Olive Owner', 'owner');
const ada = person('ada', 'Ada Admin', 'admin');
const mo = person('mo', 'Mo Member', 'member');

async function setup(store: FakeOrganizationStore) {
  const service = {
    updateOrganization: vi.fn().mockResolvedValue(undefined),
    handOver: vi.fn().mockResolvedValue(undefined),
    deleteOrganization: vi.fn().mockResolvedValue(undefined),
    removeMember: vi.fn().mockResolvedValue(undefined),
  };
  const view = await render(OrganizationGeneral, {
    providers: [
      provideRouter([]),
      { provide: OrganizationStore, useValue: store },
      { provide: OrganizationService, useValue: service },
    ],
  });
  const navigate = vi.spyOn(view.fixture.debugElement.injector.get(Router), 'navigateByUrl');
  navigate.mockResolvedValue(true);
  return { ...view, service, navigate };
}

describe('OrganizationGeneral', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  describe('name and color', () => {
    it('saves a new name and color, once something has changed', async () => {
      const user = userEvent.setup();
      const { service } = await setup(fakeOrganizationStore({ members: [olive, ada] }));

      const save = screen.getByRole('button', { name: 'Save' });
      expect(save).toBeDisabled();
      const name = screen.getByLabelText('Name');
      expect(name).toHaveValue('Acme');

      await user.clear(name);
      await user.type(name, '  Acme Robotics ');
      await user.click(screen.getByRole('radio', { name: 'Teal' }));
      expect(save).toBeEnabled();
      await user.click(save);

      expect(service.updateOrganization).toHaveBeenCalledWith('acme', {
        name: 'Acme Robotics',
        color: '#14b8a6',
      });
      expect(toast.success).toHaveBeenCalledWith('Saved.');
    });

    it('refuses a name of nothing but spaces', async () => {
      const user = userEvent.setup();
      const { service } = await setup(fakeOrganizationStore());

      const name = screen.getByLabelText('Name');
      await user.clear(name);
      await user.type(name, '   {Enter}');

      expect(service.updateOrganization).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith('A name is required.');
    });

    it('says when saving fails, and lets the person try again', async () => {
      const user = userEvent.setup();
      const { service } = await setup(fakeOrganizationStore());
      service.updateOrganization.mockRejectedValueOnce(new Error('permission-denied'));

      await user.click(screen.getByRole('radio', { name: 'Green' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("Couldn't save. Please try again."),
      );
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });

    it('shows them read-only to someone whose role cannot edit the organization', async () => {
      await setup(fakeOrganizationStore({ me: 'mo', role: 'member', members: [olive, mo] }));

      expect(screen.getByText(/only people whose role lets them edit/i)).toBeInTheDocument();
      expect(screen.getByLabelText('Name')).toHaveAttribute('readonly');
      for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    });

    it('follows the organization when it changes', async () => {
      const store = fakeOrganizationStore();
      const { fixture } = await setup(store);

      store.currentOrg.set({ ...store.currentOrg()!, name: 'Globe', color: '#22c55e' });
      fixture.detectChanges();

      expect(screen.getByLabelText('Name')).toHaveValue('Globe');
      expect(screen.getByRole('radio', { name: 'Green' })).toHaveAttribute('aria-checked', 'true');
    });
  });

  describe('handing over', () => {
    it('hands the organization to the member chosen', async () => {
      const user = userEvent.setup();
      const { service } = await setup(fakeOrganizationStore({ members: [olive, ada, mo] }));

      const handOver = screen.getByRole('button', { name: 'Hold to hand over' });
      expect(handOver).toBeDisabled();
      await user.click(screen.getByRole('combobox', { name: 'New owner' }));
      const options = await screen.findAllByRole('option');
      expect(options.map((option) => option.textContent?.trim())).toEqual([
        'Ada Admin',
        'Mo Member',
      ]);
      await user.click(screen.getByRole('option', { name: 'Mo Member' }));
      expect(screen.getByRole('combobox', { name: 'New owner' })).toHaveTextContent('Mo Member');
      confirm('Hold to hand over');

      await waitFor(() => expect(service.handOver).toHaveBeenCalledWith('acme', 'olive', 'mo'));
      expect(toast.success).toHaveBeenCalledWith('Mo Member owns Acme now.');
    });

    it('forgets a new owner who leaves before the hand-over', async () => {
      const user = userEvent.setup();
      const store = fakeOrganizationStore({ members: [olive, ada, mo] });
      const { service, fixture } = await setup(store);

      await user.click(screen.getByRole('combobox', { name: 'New owner' }));
      await user.click(await screen.findByRole('option', { name: 'Ada Admin' }));
      store.members.set([olive, mo]);
      fixture.detectChanges();

      expect(screen.getByRole('combobox', { name: 'New owner' })).not.toHaveTextContent('Ada');
      confirm('Hold to hand over');
      expect(service.handOver).not.toHaveBeenCalled();
    });

    it('asks for someone to hand it to when the owner is alone in it', async () => {
      await setup(fakeOrganizationStore({ members: [olive] }));

      expect(screen.getByText(/add someone to the organization/i)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Hold to hand over' })).not.toBeInTheDocument();
    });

    it('says when handing over fails', async () => {
      const user = userEvent.setup();
      const { service } = await setup(fakeOrganizationStore({ members: [olive, ada] }));
      service.handOver.mockRejectedValueOnce(new Error('offline'));

      await user.click(screen.getByRole('combobox', { name: 'New owner' }));
      await user.click(await screen.findByRole('option', { name: 'Ada Admin' }));
      confirm('Hold to hand over');

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("Couldn't hand Acme over. Please try again."),
      );
    });

    it('hands over nothing before a new owner is chosen, or once signed out', async () => {
      const store = fakeOrganizationStore({ members: [olive, ada] });
      const { service, fixture } = await setup(store);
      const general = fixture.componentInstance as unknown as {
        handOver(org: unknown): Promise<void>;
        successorId: { set(id: string): void };
      };

      await general.handOver(store.currentOrg());
      general.successorId.set('ada');
      store.userId.set(null);
      await general.handOver(store.currentOrg());

      expect(service.handOver).not.toHaveBeenCalled();
    });

    it('is offered only to the owner', async () => {
      await setup(fakeOrganizationStore({ me: 'ada', role: 'admin', members: [olive, ada] }));

      expect(screen.queryByRole('heading', { name: 'Hand over' })).not.toBeInTheDocument();
    });
  });

  describe('deleting and leaving', () => {
    it('lets the owner delete the organization, then goes home', async () => {
      const { service, navigate } = await setup(fakeOrganizationStore({ members: [olive] }));

      const zone = screen.getByTestId('organization-danger-zone');
      expect(within(zone).getByText(/deletes its boards, offices/i)).toBeInTheDocument();
      confirm('Hold to delete Acme');

      await waitFor(() => expect(service.deleteOrganization).toHaveBeenCalledWith('acme'));
      expect(toast.success).toHaveBeenCalledWith('Deleted Acme.');
      expect(navigate).toHaveBeenCalledWith('/');
    });

    it('stays put when deleting fails', async () => {
      const { service, navigate } = await setup(fakeOrganizationStore());
      service.deleteOrganization.mockRejectedValueOnce(new Error('offline'));

      confirm('Hold to delete Acme');

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("Couldn't delete Acme. Please try again."),
      );
      expect(navigate).not.toHaveBeenCalled();
    });

    it('lets anyone else leave, then goes home', async () => {
      const { service, navigate } = await setup(
        fakeOrganizationStore({ me: 'mo', role: 'member', members: [olive, mo] }),
      );

      expect(screen.getByRole('heading', { name: 'Leave the organization' })).toBeInTheDocument();
      confirm('Hold to leave Acme');

      await waitFor(() => expect(service.removeMember).toHaveBeenCalledWith('acme', 'mo'));
      expect(toast.success).toHaveBeenCalledWith('You left Acme.');
      expect(navigate).toHaveBeenCalledWith('/');
    });

    it('stays put when leaving fails, and leaves nothing once signed out', async () => {
      const store = fakeOrganizationStore({ me: 'mo', role: 'member', members: [olive, mo] });
      const { service, navigate, fixture } = await setup(store);
      service.removeMember.mockRejectedValueOnce(new Error('offline'));

      confirm('Hold to leave Acme');
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("Couldn't leave Acme. Please try again."),
      );

      store.userId.set(null);
      fixture.detectChanges();
      confirm('Hold to leave Acme');
      expect(service.removeMember).toHaveBeenCalledTimes(1);
      expect(navigate).not.toHaveBeenCalled();
    });

    it("can't delete or leave someone's only organization", async () => {
      const store = fakeOrganizationStore({ organizationCount: 1 });
      const { fixture } = await setup(store);

      expect(screen.getByText(/your only organization, so you can't delete it/i)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Hold to delete Acme' })).toBeDisabled();

      store.role.set('member');
      fixture.detectChanges();
      expect(screen.getByText(/your only organization, so you can't leave it/i)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Hold to leave Acme' })).toBeDisabled();
    });
  });

  it('shows nothing until there is an organization', async () => {
    const { container } = await setup(fakeOrganizationStore({ org: null }));

    expect(container.textContent?.trim()).toBe('');
  });
});
