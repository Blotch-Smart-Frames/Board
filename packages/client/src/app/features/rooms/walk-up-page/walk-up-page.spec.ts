import { computed, signal } from '@angular/core';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { AuthStore } from '../../../core/auth/auth.store';
import { RoomsWalkUpService } from '../../../core/services/rooms-walk-up.service';
import type { WalkUpBooking, WalkUpStatus } from '../../../shared/types/board';
import { WALK_UP_REFRESH_MS, WalkUpPage } from './walk-up-page';

const MINUTE = 60_000;
/** 9:00 AM in UTC, the room's zone. */
const NOW = Date.UTC(2026, 9, 13, 9, 0);
const at = (minutes: number) => NOW + minutes * MINUTE;
const TOKEN_KEY = 'board.doorToken:hq/boardroom';
const link = { officeId: 'hq', roomId: 'boardroom', token: 'd123' };

const meeting = (id: string, start: number, end: number, extra: Partial<WalkUpBooking> = {}) =>
  ({
    id,
    start: at(start),
    end: at(end),
    title: null,
    organizer: null,
    checkedIn: false,
    checkInDeadline: null,
    agenda: [],
    walkUp: false,
    ...extra,
  }) satisfies WalkUpBooking;

function roomStatus(extra: Partial<WalkUpStatus> = {}): WalkUpStatus {
  return {
    room: {
      name: 'Boardroom',
      capacity: 8,
      floor: '2nd floor',
      timeZone: 'UTC',
      checkInRequired: false,
    },
    now: NOW,
    bookings: [],
    status: 'free',
    until: null,
    current: null,
    checkIn: null,
    bookOptions: [],
    signInToBook: false,
    ...extra,
  };
}

/** What the Firebase SDK rejects with when a callable refuses. */
const callableError = (code: string, message: string) =>
  Object.assign(new Error(message), { code: `functions/${code}` });

type Setup = { token?: string | null; statuses?: (WalkUpStatus | Error)[]; signedIn?: boolean };

async function setup({ token = 'd123', statuses = [roomStatus()], signedIn = false }: Setup = {}) {
  const queue = [...statuses];
  const service = {
    status: vi.fn(() => {
      const next = queue.length > 1 ? queue.shift() : queue[0];
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next as WalkUpStatus);
    }),
    book: vi.fn().mockResolvedValue('b-new'),
    change: vi.fn().mockResolvedValue(undefined),
  };
  const user = signal<{ uid: string } | null>(signedIn ? { uid: 'member' } : null);
  const authStore = {
    user,
    isAuthenticated: computed(() => !!user()),
    login: vi.fn().mockResolvedValue(undefined),
  };
  const router = { navigate: vi.fn().mockResolvedValue(true) };
  const route = {
    snapshot: {
      paramMap: convertToParamMap({ officeId: 'hq', roomId: 'boardroom' }),
      queryParamMap: convertToParamMap(token ? { t: token } : {}),
    },
  };
  const view = await render(WalkUpPage, {
    providers: [
      { provide: RoomsWalkUpService, useValue: service },
      { provide: AuthStore, useValue: authStore },
      { provide: Router, useValue: router },
      { provide: ActivatedRoute, useValue: route },
    ],
  });
  return { ...view, service, authStore, router, route, user };
}

/** Assistive tech's synthetic click (detail 0) confirms without a hold. */
const confirm = (button: HTMLElement) => fireEvent.click(button, { detail: 0 });

describe('WalkUpPage', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => vi.useRealTimers());

  describe('the door link', () => {
    it("moves the QR code's token out of the address bar into session storage", async () => {
      const { service, router, route } = await setup();

      expect(sessionStorage.getItem(TOKEN_KEY)).toBe('d123');
      expect(router.navigate).toHaveBeenCalledWith([], {
        relativeTo: route,
        queryParams: { t: null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
      expect(service.status).toHaveBeenCalledWith(link);
      expect(await screen.findByRole('heading', { name: 'Boardroom' })).toBeInTheDocument();
    });

    it('reads the token back after a reload', async () => {
      sessionStorage.setItem(TOKEN_KEY, 'd123');
      const { service, router } = await setup({ token: null });

      expect(router.navigate).not.toHaveBeenCalled();
      expect(service.status).toHaveBeenCalledWith(link);
    });

    it('still works with the QR code when the browser refuses session storage', async () => {
      const blocked = () => {
        throw new DOMException('Storage is blocked', 'SecurityError');
      };
      const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
      const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
      try {
        const { service, router } = await setup();

        expect(router.navigate).toHaveBeenCalled();
        expect(service.status).toHaveBeenCalledWith(link);
        expect(await screen.findByRole('heading', { name: 'Boardroom' })).toBeInTheDocument();
      } finally {
        setItem.mockRestore();
        getItem.mockRestore();
      }
    });

    it('asks for the QR code when the browser refuses session storage and there is no token', async () => {
      const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('Storage is blocked', 'SecurityError');
      });
      try {
        const { service } = await setup({ token: null });

        expect(
          screen.getByText('Scan the QR code by the room to open its page.'),
        ).toBeInTheDocument();
        expect(service.status).not.toHaveBeenCalled();
      } finally {
        getItem.mockRestore();
      }
    });

    it('asks for the QR code without a token', async () => {
      const { service } = await setup({ token: null });

      expect(
        screen.getByText('Scan the QR code by the room to open its page.'),
      ).toBeInTheDocument();
      expect(service.status).not.toHaveBeenCalled();
    });

    it('explains an expired link, and tries again on request', async () => {
      const user = userEvent.setup();
      const expired = callableError(
        'permission-denied',
        'This link has expired. Scan the code at the room again.',
      );
      const { service } = await setup({ statuses: [expired, roomStatus()] });

      expect(await screen.findByRole('alert')).toHaveTextContent('This link has expired.');
      await user.click(screen.getByRole('button', { name: 'Try again' }));

      expect(await screen.findByRole('heading', { name: 'Boardroom' })).toBeInTheDocument();
      expect(service.status).toHaveBeenCalledTimes(2);
    });
  });

  describe('a free room', () => {
    it("says it's free for the rest of the day when nothing's booked", async () => {
      await setup({ statuses: [roomStatus({ room: { ...roomStatus().room, floor: null } })] });

      expect(await screen.findByText('Free for the rest of today')).toBeInTheDocument();
      expect(screen.getByText(/Seats 8/).textContent?.trim()).toBe('Seats 8');
      expect(screen.getByText('Nothing else is booked today.')).toBeInTheDocument();
      expect(screen.getByText('Updated 9:00 AM')).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Book it now' })).not.toBeInTheDocument();
    });

    it("lists what's on later, and books the room now under the name given", async () => {
      const user = userEvent.setup();
      const later = meeting('b1', 60, 90, { title: 'Quarterly review', organizer: 'Alice' });
      const { service } = await setup({
        statuses: [roomStatus({ bookings: [later], until: at(60), bookOptions: [15, 30, 45, 60] })],
      });

      expect(await screen.findByText('Free until 10:00 AM')).toBeInTheDocument();
      expect(screen.getByText('Seats 8 · 2nd floor', { exact: false })).toBeInTheDocument();
      const list = screen.getByRole('list');
      expect(within(list).getByText('Quarterly review · Alice')).toBeInTheDocument();
      expect(within(list).getByText('10:00 AM – 10:30 AM')).toBeInTheDocument();

      await user.type(screen.getByLabelText('Your name (optional)'), '  Sam  ');
      await user.click(screen.getByRole('button', { name: '30 minutes' }));

      expect(service.book).toHaveBeenCalledWith(link, 30, 'Sam');
      await waitFor(() => expect(service.status).toHaveBeenCalledTimes(2));
    });

    it('books without a name when none is given', async () => {
      const user = userEvent.setup();
      const { service } = await setup({ statuses: [roomStatus({ bookOptions: [15] })] });

      await user.click(await screen.findByRole('button', { name: '15 minutes' }));

      expect(service.book).toHaveBeenCalledWith(link, 15, undefined);
    });

    it('books for a signed-in member without asking their name', async () => {
      const user = userEvent.setup();
      const { service } = await setup({
        signedIn: true,
        statuses: [roomStatus({ bookOptions: [15] })],
      });

      await user.click(await screen.findByRole('button', { name: '15 minutes' }));

      expect(screen.queryByLabelText('Your name (optional)')).not.toBeInTheDocument();
      expect(service.book).toHaveBeenCalledWith(link, 15, undefined);
    });

    it("shows why a booking didn't work", async () => {
      const user = userEvent.setup();
      const { service } = await setup({ statuses: [roomStatus({ bookOptions: [15] })] });
      service.book.mockRejectedValue(
        callableError('failed-precondition', 'The room is already booked for part of that time.'),
      );

      await user.click(await screen.findByRole('button', { name: '15 minutes' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('already booked');
      expect(screen.getByRole('button', { name: '15 minutes' })).toBeEnabled();
    });

    it('asks people to sign in when only members may book, and checks again once they have', async () => {
      const user = userEvent.setup();
      const {
        authStore,
        service,
        user: signedInUser,
      } = await setup({
        statuses: [roomStatus({ signInToBook: true }), roomStatus({ bookOptions: [15] })],
      });

      await user.click(await screen.findByRole('button', { name: 'Sign in' }));
      expect(authStore.login).toHaveBeenCalled();

      signedInUser.set({ uid: 'member' });
      expect(await screen.findByRole('button', { name: '15 minutes' })).toBeInTheDocument();
      expect(service.status).toHaveBeenCalledTimes(2);
    });

    it("tells someone signed in who isn't in the office that only its members may book", async () => {
      await setup({ signedIn: true, statuses: [roomStatus({ signInToBook: true })] });

      expect(
        await screen.findByText(
          "Only people in this office's organization whose role books rooms can book this room here.",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    });

    it('stays usable when signing in is abandoned', async () => {
      const user = userEvent.setup();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { authStore } = await setup({ statuses: [roomStatus({ signInToBook: true })] });
      authStore.login.mockRejectedValue(new Error('popup closed'));

      await user.click(await screen.findByRole('button', { name: 'Sign in' }));

      expect(warn).toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
      warn.mockRestore();
    });
  });

  describe('a room in use', () => {
    it('lets whoever booked at the door extend or end the meeting', async () => {
      const user = userEvent.setup();
      const now = meeting('walk-up', -10, 20, {
        organizer: 'Walk-up booking',
        walkUp: true,
        checkedIn: true,
      });
      const { service } = await setup({
        statuses: [roomStatus({ status: 'busy', until: at(20), current: 0, bookings: [now] })],
      });

      expect(await screen.findByText('Busy until 9:20 AM')).toBeInTheDocument();
      expect(screen.getByText('Walk-up booking')).toBeInTheDocument();
      expect(screen.getByText('8:50 AM – 9:20 AM')).toBeInTheDocument();
      expect(screen.getByText('Nothing else is booked today.')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Extend 15 minutes' }));
      expect(service.change).toHaveBeenCalledWith(link, 'extend', 'walk-up');
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Hold to end now' })).toBeEnabled(),
      );
      confirm(screen.getByRole('button', { name: 'Hold to end now' }));
      expect(service.change).toHaveBeenCalledWith(link, 'end', 'walk-up');
    });

    it("doesn't offer to change a meeting booked in Board", async () => {
      const now = meeting('board', -10, 50, {
        title: 'Quarterly review',
        organizer: 'Alice',
        checkedIn: true,
      });
      await setup({
        statuses: [roomStatus({ status: 'busy', until: at(50), current: 0, bookings: [now] })],
      });

      expect(await screen.findByText('Quarterly review · Alice')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Extend 15 minutes' })).not.toBeInTheDocument();
      expect(screen.queryByRole('list', { name: 'Agenda' })).not.toBeInTheDocument();
    });

    it("shows the agenda of the meeting that's on", async () => {
      const now = meeting('board', -10, 50, {
        title: 'Quarterly review',
        organizer: 'Alice',
        checkedIn: true,
        agenda: ['Revenue', 'Hiring'],
      });
      await setup({
        statuses: [roomStatus({ status: 'busy', until: at(50), current: 0, bookings: [now] })],
      });

      const agenda = await screen.findByRole('list', { name: 'Agenda' });
      expect(
        within(agenda)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual(['Revenue', 'Hiring']);
    });

    it('lets people check in to a meeting waiting for them', async () => {
      const user = userEvent.setup();
      const waiting = meeting('b1', -2, 30, { checkInDeadline: at(8) });
      const { service } = await setup({
        statuses: [
          roomStatus({
            status: 'check-in',
            until: at(8),
            current: 0,
            checkIn: 0,
            bookings: [waiting],
          }),
        ],
      });

      expect(await screen.findByText('Check in by 9:08 AM')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Check in to Booked' }));

      expect(service.change).toHaveBeenCalledWith(link, 'checkIn', 'b1');
    });
  });

  it('fetches the status again every 30 seconds while it has one', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service, fixture } = await setup({ statuses: [new Error('offline'), roomStatus()] });
    await screen.findByRole('alert');

    vi.advanceTimersByTime(WALK_UP_REFRESH_MS);
    expect(service.status).toHaveBeenCalledTimes(1);

    fixture.componentInstance['status'].reload();
    await screen.findByRole('heading', { name: 'Boardroom' });
    vi.advanceTimersByTime(WALK_UP_REFRESH_MS);
    await fixture.whenStable();
    expect(service.status).toHaveBeenCalledTimes(3);

    fixture.destroy();
    vi.advanceTimersByTime(WALK_UP_REFRESH_MS);
    expect(service.status).toHaveBeenCalledTimes(3);
  });
});
