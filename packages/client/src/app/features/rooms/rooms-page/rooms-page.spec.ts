import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { render, screen, waitFor } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { BehaviorSubject } from 'rxjs';
import { onSnapshot } from 'firebase/firestore';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import { AuthStore } from '../../../core/auth/auth.store';
import { OrganizationStore } from '../../../core/organization/organization.store';
import { OrganizationSwitcher } from '../../../core/organization/organization-switcher';
import { OfficeService } from '../../../core/services/office.service';
import { RoomsBookingService } from '../../../core/services/rooms-booking.service';
import type { Office } from '../../../shared/types/board';
import { fakeOrganizationStore } from '../../../../testing/fake-organization-store';
import { OfficesStore } from '../data/offices.store';
import { RoomsPage } from './rooms-page';

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segments: string[]) => ({ kind: 'collection', segments })),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ kind: 'doc', segments })),
  query: vi.fn((ref: unknown) => ref),
  orderBy: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  Timestamp: { fromMillis: vi.fn() },
  onSnapshot: vi.fn(),
}));

const hq = { id: 'hq', name: 'HQ', orgId: 'acme', timeZone: 'Europe/London' } as Office;

function makeOfficesStore(offices: Office[], isLoading = false, canCreate = true) {
  return {
    offices: signal(offices),
    isLoading: signal(isLoading),
    canCreate: signal(canCreate),
    createOffice: vi.fn().mockResolvedValue('new-office'),
  };
}

async function setUp(
  officeId: string | null,
  officesStore = makeOfficesStore([]),
  roomId: string | null = null,
) {
  // The selected office's document and (empty) room list, straight away.
  vi.mocked(onSnapshot).mockImplementation((ref: unknown, next: unknown) => {
    const { id, ...data } = hq;
    const onNext = next as (snapshot: unknown) => void;
    onNext(
      (ref as { kind: string }).kind === 'doc'
        ? { exists: () => true, id, data: () => data }
        : { docs: [] },
    );
    return vi.fn();
  });
  const paramMap = new BehaviorSubject(
    convertToParamMap({ ...(officeId && { officeId }), ...(roomId && { roomId }) }),
  );
  const view = await render(RoomsPage, {
    providers: [
      provideRouter([]),
      {
        provide: ActivatedRoute,
        useValue: { paramMap, snapshot: { queryParamMap: convertToParamMap({}) } },
      },
      { provide: FIRESTORE_DB, useValue: {} },
      { provide: AuthStore, useValue: { user: signal({ uid: 'olive' }) } },
      { provide: OrganizationStore, useValue: fakeOrganizationStore() },
      { provide: OrganizationSwitcher, useValue: { switchTo: vi.fn() } },
      { provide: OfficeService, useValue: {} },
      { provide: RoomsBookingService, useValue: {} },
      { provide: OfficesStore, useValue: officesStore },
    ],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  view.fixture.detectChanges();
  return { ...view, navigate, officesStore, paramMap };
}

describe('RoomsPage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows the selected office', async () => {
    await setUp('hq', makeOfficesStore([hq]));

    expect(await screen.findByRole('heading', { name: 'HQ' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'HQ' })).toHaveAttribute('href', '/rooms/hq');
  });

  it("shows a room's schedule when one is selected", async () => {
    await setUp('hq', makeOfficesStore([hq]), 'gone');

    expect(await screen.findByRole('link', { name: 'All rooms' })).toHaveAttribute(
      'href',
      '/rooms/hq',
    );
    expect(screen.getByText('Room not found')).toBeInTheDocument();
  });

  it('opens your first office when none is selected', async () => {
    const officesStore = makeOfficesStore([], true);
    const { navigate, fixture } = await setUp(null, officesStore);
    expect(navigate).not.toHaveBeenCalled();

    officesStore.isLoading.set(false);
    officesStore.offices.set([hq]);
    fixture.detectChanges();

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(['/rooms', 'hq'], { replaceUrl: true }),
    );
  });

  it('invites you to create your first office', async () => {
    const user = userEvent.setup();
    const { navigate, officesStore } = await setUp(null);

    expect(screen.getByText('Meeting rooms')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create an office' }));
    await user.type(await screen.findByLabelText('Name'), 'HQ{Enter}');

    expect(officesStore.createOffice).toHaveBeenCalledWith(expect.objectContaining({ name: 'HQ' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(['/rooms', 'new-office']));
  });

  it('opens a new office once it has saved, not as soon as it joins the list', async () => {
    const user = userEvent.setup();
    const officesStore = makeOfficesStore([]);
    let finish!: (officeId: string) => void;
    officesStore.createOffice.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { navigate, fixture, paramMap } = await setUp(null, officesStore);
    navigate.mockImplementation(async (commands) => {
      paramMap.next(convertToParamMap({ officeId: (commands as string[])[1] }));
      return true;
    });

    await user.click(screen.getByRole('button', { name: 'Create an office' }));
    await user.type(await screen.findByLabelText('Name'), 'HQ{Enter}');
    // The office is in the list as soon as it's written here, before the server has it.
    officesStore.offices.set([{ ...hq, id: 'new-office' }]);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(navigate).not.toHaveBeenCalled();

    finish('new-office');

    await waitFor(() => expect(navigate).toHaveBeenCalledWith(['/rooms', 'new-office']));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('opens your first office again if creating one fails', async () => {
    const user = userEvent.setup();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const officesStore = makeOfficesStore([]);
    let fail!: (error: Error) => void;
    officesStore.createOffice.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const { navigate, fixture } = await setUp(null, officesStore);

    await user.click(screen.getByRole('button', { name: 'Create an office' }));
    await user.type(await screen.findByLabelText('Name'), 'HQ{Enter}');
    // Someone else in the organization adds an office meanwhile.
    officesStore.offices.set([hq]);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(navigate).not.toHaveBeenCalled();

    fail(new Error('unavailable'));

    expect(await screen.findByText('Something went wrong. Please try again.')).toBeInTheDocument();
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(['/rooms', 'hq'], { replaceUrl: true }),
    );
    logged.mockRestore();
  });

  it("doesn't open the new office if you left the page while it saved", async () => {
    const user = userEvent.setup();
    const officesStore = makeOfficesStore([]);
    let finish!: (officeId: string) => void;
    officesStore.createOffice.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { navigate, fixture } = await setUp(null, officesStore);

    await user.click(screen.getByRole('button', { name: 'Create an office' }));
    await user.type(await screen.findByLabelText('Name'), 'HQ{Enter}');
    fixture.destroy();
    finish('new-office');
    await Promise.resolve();

    await waitFor(() => expect(officesStore.createOffice).toHaveBeenCalled());
    expect(navigate).not.toHaveBeenCalledWith(['/rooms', 'new-office']);
  });

  it("says who can create an office to a role that can't", async () => {
    await setUp(null, makeOfficesStore([], false, false));

    expect(
      screen.getByText(/Someone whose role manages offices can create one/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create an office' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New office' })).not.toBeInTheDocument();
  });

  it('creates an office from the office list', async () => {
    const user = userEvent.setup();
    await setUp('hq', makeOfficesStore([hq]));

    await user.click(screen.getByRole('button', { name: 'New office' }));

    expect(await screen.findByRole('heading', { name: 'New office' })).toBeInTheDocument();
  });
});
