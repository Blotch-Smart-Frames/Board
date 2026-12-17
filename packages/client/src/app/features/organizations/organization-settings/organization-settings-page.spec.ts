import { provideRouter } from '@angular/router';
import { render, screen } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { OrganizationStore } from '../../../core/organization/organization.store';
import { OrganizationService } from '../../../core/services/organization.service';
import { UserService } from '../../../core/services/user.service';
import {
  customRole,
  fakeOrganizationStore,
  person,
  type FakeOrganizationStore,
} from '../../../../testing/fake-organization-store';
import { OrganizationSettingsPage } from './organization-settings-page';

async function setup(store: FakeOrganizationStore) {
  return render(OrganizationSettingsPage, {
    providers: [
      provideRouter([]),
      { provide: OrganizationStore, useValue: store },
      { provide: OrganizationService, useValue: {} },
      { provide: UserService, useValue: {} },
    ],
  });
}

describe('OrganizationSettingsPage', () => {
  it("heads the page with the organization and the person's role, and moves between tabs", async () => {
    const user = userEvent.setup();
    const guests = customRole('r-guests', 'Guests', ['rooms.book']);
    await setup(
      fakeOrganizationStore({
        me: 'gus',
        role: 'r-guests',
        customRoles: [guests],
        members: [person('gus', 'Gus Guest', 'r-guests', [guests])],
      }),
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Acme' })).toBeInTheDocument();
    expect(screen.getByText('Your role: Guests')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Name and color' })).toBeVisible();

    await user.click(screen.getByRole('tab', { name: 'Members' }));
    expect(await screen.findByRole('heading', { name: 'Members' })).toBeVisible();

    await user.click(screen.getByRole('tab', { name: 'Roles' }));
    expect(await screen.findByRole('heading', { name: 'What each role can do' })).toBeVisible();
  });

  it('shows placeholders until the organization loads', async () => {
    const store = fakeOrganizationStore({ org: null, role: null });
    await setup(store);

    expect(screen.getByLabelText('Loading the organization')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  });

  it('names no role while the person has none', async () => {
    await setup(fakeOrganizationStore({ role: null }));

    expect(screen.getByText(/^Your role:\s*$/)).toBeInTheDocument();
  });
});
