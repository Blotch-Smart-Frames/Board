import { DOCUMENT } from '@angular/core';
import { fireEvent, render, screen, waitFor } from '@testing-library/angular';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { RoomsAdminService } from '../../../core/services/rooms-admin.service';
import type {
  GoogleCalendarOption,
  OfficeGoogleConnection,
  Room,
} from '../../../shared/types/board';
import { OfficeGoogleDialog } from './office-google-dialog';

const connected = {
  email: 'rooms@example.com',
  status: 'connected',
  connectedBy: 'owner',
  connectedAt: null,
} as unknown as OfficeGoogleConnection;

const CALENDARS: GoogleCalendarOption[] = [
  { id: 'c_1@resource', name: 'Boardroom (8)', access: 'writer', primary: false, isResource: true },
  { id: 'me@example.com', name: 'Rooms', access: 'owner', primary: true, isResource: false },
  {
    id: 'busy@example.com',
    name: 'Busy',
    access: 'freeBusyReader',
    primary: false,
    isResource: false,
  },
  { id: 'team@example.com', name: 'Team', access: 'reader', primary: false, isResource: false },
  { id: 'ops@example.com', name: 'Ops', access: 'writer', primary: false, isResource: false },
];

const room = (id: string, name: string, calendar: Room['calendar'] = null) =>
  ({ id, name, calendar }) as unknown as Room;
const ROOMS = [
  room('r1', 'Boardroom', { id: 'c_1@resource', name: 'Boardroom (8)', access: 'writer' }),
  room('r2', 'Huddle'),
];

/** Opens `select` and picks its option named `name`. */
async function pick(user: UserEvent, select: HTMLElement, name: string): Promise<void> {
  await user.click(select);
  await user.click(await screen.findByRole('option', { name }));
}

/** A Firebase callable error, which carries a code the dialog reads. */
const callableError = (message: string) =>
  Object.assign(new Error(message), { code: 'functions/failed-precondition' });

function adminService() {
  return {
    startGoogleConnect: vi.fn().mockResolvedValue('https://accounts.google.com/o/oauth2/v2/auth?x'),
    disconnectGoogle: vi.fn().mockResolvedValue(undefined),
    listGoogleCalendars: vi.fn().mockResolvedValue(CALENDARS),
    linkCalendar: vi.fn().mockResolvedValue(undefined),
    unlinkCalendar: vi.fn().mockResolvedValue(undefined),
  };
}

async function open(
  google: OfficeGoogleConnection | null = connected,
  rooms: Room[] = ROOMS,
  admin = adminService(),
  { settle = true, canConnect = true, canLink = true } = {},
) {
  const assign = vi.fn();
  // Only the dialog's `location` is faked; everything else is the real document.
  const fakeDocument = new Proxy(document, {
    get(target, prop) {
      if (prop === 'location') return { assign };
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const view = await render(OfficeGoogleDialog, {
    inputs: { officeId: 'hq', google, rooms, canConnect, canLink },
    providers: [{ provide: RoomsAdminService, useValue: admin }],
    componentProviders: [{ provide: DOCUMENT, useValue: fakeDocument }],
  });
  view.fixture.componentInstance.open();
  view.fixture.detectChanges();
  // A test holding a request open can't wait for the app to settle.
  if (settle) await view.fixture.whenStable();
  await screen.findByRole('heading', { name: 'Google Calendar' });
  return { ...view, admin, assign };
}

const ref = (roomId: string) => ({ officeId: 'hq', roomId });

describe('OfficeGoogleDialog', () => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined));

  describe('without an account', () => {
    it('sends the admin to Google to connect one', async () => {
      const user = userEvent.setup();
      const { admin, assign } = await open(null);

      expect(screen.queryByRole('heading', { name: 'Room calendars' })).not.toBeInTheDocument();
      expect(admin.listGoogleCalendars).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Connect Google account' }));

      expect(admin.startGoogleConnect).toHaveBeenCalledWith('hq');
      await waitFor(() =>
        expect(assign).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?x'),
      );
      expect(screen.getByRole('button', { name: 'Connect Google account' })).toBeDisabled();
    });

    it("says why it couldn't start, and lets them try again", async () => {
      const user = userEvent.setup();
      const admin = adminService();
      admin.startGoogleConnect.mockRejectedValueOnce(
        callableError("Google Calendar isn't set up for this Board."),
      );
      await open(null, ROOMS, admin);

      await user.click(screen.getByRole('button', { name: 'Connect Google account' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        "Google Calendar isn't set up for this Board.",
      );
      expect(screen.getByRole('button', { name: 'Connect Google account' })).toBeEnabled();
    });
  });

  describe('with an account', () => {
    it("shows the account and each room's calendar", async () => {
      const user = userEvent.setup();
      await open();

      expect(screen.getByText('rooms@example.com')).toBeInTheDocument();
      const boardroom = await screen.findByLabelText('Boardroom');
      expect(boardroom).toHaveTextContent('Boardroom (8) (room)');
      expect(screen.getByLabelText('Huddle')).toHaveTextContent('No calendar');
      await user.click(boardroom);
      expect(
        (await screen.findAllByRole('option')).map((option) => option.textContent?.trim()),
      ).toEqual([
        'No calendar',
        'Boardroom (8) (room)',
        'Rooms (main calendar)',
        'Busy (busy times only)',
        'Team (read only)',
        'Ops',
      ]);
      expect(screen.getByRole('option', { name: 'Busy (busy times only)' })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
    });

    it('links and unlinks calendars', async () => {
      const user = userEvent.setup();
      const { admin } = await open();

      await pick(user, await screen.findByLabelText('Huddle'), 'Team (read only)');
      expect(admin.linkCalendar).toHaveBeenCalledWith(ref('r2'), 'team@example.com');
      expect(screen.getByLabelText('Huddle')).toHaveTextContent('Team (read only)');

      await pick(user, screen.getByLabelText('Boardroom'), 'No calendar');
      expect(admin.unlinkCalendar).toHaveBeenCalledWith(ref('r1'));
      await waitFor(() => expect(screen.getByLabelText('Boardroom')).toBeEnabled());
    });

    it('puts the room back on its saved calendar when a change fails', async () => {
      const user = userEvent.setup();
      const admin = adminService();
      admin.linkCalendar.mockRejectedValueOnce(
        callableError('"Boardroom" already uses that calendar.'),
      );
      await open(connected, ROOMS, admin);

      const huddle = await screen.findByLabelText('Huddle');
      await pick(user, huddle, 'Boardroom (8) (room)');

      expect(await screen.findByRole('alert')).toHaveTextContent(
        '"Boardroom" already uses that calendar.',
      );
      expect(huddle).toHaveTextContent('No calendar');
      expect(huddle).toBeEnabled();
    });

    it("keeps showing a linked calendar the account can't see any more", async () => {
      const user = userEvent.setup();
      await open(connected, [
        room('r1', 'Boardroom', { id: 'gone@example.com', name: 'Old', access: 'reader' }),
      ]);

      const select = await screen.findByLabelText('Boardroom');
      expect(select).toHaveTextContent('Old (no longer shared)');
      await user.click(select);
      expect(await screen.findByRole('option', { name: 'Old (no longer shared)' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    });

    it("keeps showing a room's pick while it saves, as other rooms change", async () => {
      const user = userEvent.setup();
      const admin = adminService();
      let finish!: () => void;
      admin.linkCalendar.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
      const { fixture } = await open(connected, ROOMS, admin);

      await pick(user, await screen.findByLabelText('Huddle'), 'Team (read only)');
      // Someone unlinks the Boardroom meanwhile.
      fixture.componentRef.setInput('rooms', [room('r1', 'Boardroom'), room('r2', 'Huddle')]);
      fixture.detectChanges();

      expect(screen.getByLabelText('Boardroom')).toHaveTextContent('No calendar');
      expect(screen.getByLabelText('Huddle')).toHaveTextContent('Team (read only)');
      finish();
      await waitFor(() => expect(screen.getByLabelText('Huddle')).toBeEnabled());
      const team = { id: 'team@example.com', name: 'Team', access: 'reader' } as Room['calendar'];
      fixture.componentRef.setInput('rooms', [room('r1', 'Boardroom'), room('r2', 'Huddle', team)]);
      fixture.detectChanges();
      expect(screen.getByLabelText('Huddle')).toHaveTextContent('Team (read only)');
    });

    it('shows a placeholder while the calendars load, then asks for a room when there are none', async () => {
      let resolve!: (calendars: GoogleCalendarOption[]) => void;
      const admin = adminService();
      admin.listGoogleCalendars.mockReturnValueOnce(new Promise((done) => (resolve = done)));
      const { fixture } = await open(connected, ROOMS, admin, { settle: false });
      // The rooms haven't loaded either.
      fixture.componentRef.setInput('rooms', undefined);

      expect(await screen.findByLabelText('Loading calendars')).toBeInTheDocument();
      resolve(CALENDARS);
      await fixture.whenStable();
      expect(screen.getByText('Add a room, then link its calendar.')).toBeInTheDocument();
    });

    it("says why the calendars couldn't be listed", async () => {
      const admin = adminService();
      admin.listGoogleCalendars.mockRejectedValueOnce(
        callableError(
          "Google didn't let Board see the account's calendars. Connect the account again.",
        ),
      );
      await open(connected, ROOMS, admin);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        "Google didn't let Board see the account's calendars.",
      );
      expect(screen.queryByLabelText('Boardroom')).not.toBeInTheDocument();
    });

    it('keeps a room that is still saving disabled after reopening', async () => {
      const user = userEvent.setup();
      const admin = adminService();
      let finish!: () => void;
      admin.linkCalendar.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
      const { fixture } = await open(connected, ROOMS, admin, { settle: false });

      await pick(user, await screen.findByLabelText('Huddle'), 'Team (read only)');
      fixture.componentInstance.close();
      fixture.componentInstance.open();
      fixture.detectChanges();

      expect(await screen.findByLabelText('Huddle')).toBeDisabled();
      finish();
      await waitFor(() => expect(screen.getByLabelText('Huddle')).toBeEnabled());
    });

    it('reads the calendars afresh each time it opens', async () => {
      const { admin, fixture } = await open();
      await screen.findByLabelText('Boardroom');

      fixture.componentInstance.close();
      fixture.componentInstance.open();
      await fixture.whenStable();

      expect(admin.listGoogleCalendars).toHaveBeenCalledTimes(2);
    });

    it('disconnects the account', async () => {
      const { admin } = await open();

      fireEvent.click(screen.getByRole('button', { name: 'Hold to disconnect' }), { detail: 0 });

      expect(admin.disconnectGoogle).toHaveBeenCalledWith('hq');
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Hold to disconnect' })).toBeEnabled(),
      );
    });

    it("says why it couldn't disconnect", async () => {
      const admin = adminService();
      admin.disconnectGoogle.mockRejectedValueOnce(new Error('offline'));
      await open(connected, ROOMS, admin);

      fireEvent.click(screen.getByRole('button', { name: 'Hold to disconnect' }), { detail: 0 });

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Something went wrong. Please try again.',
      );
    });
  });

  describe('when Google stopped accepting the account', () => {
    it('asks to connect again, and hides the rooms until then', async () => {
      const user = userEvent.setup();
      const { admin, assign } = await open({ ...connected, status: 'reauth_required' });

      expect(screen.getByRole('alert')).toHaveTextContent(
        "Google stopped accepting Board's access.",
      );
      expect(screen.queryByRole('heading', { name: 'Room calendars' })).not.toBeInTheDocument();
      expect(admin.listGoogleCalendars).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Connect again' }));
      await waitFor(() => expect(assign).toHaveBeenCalled());
    });
  });

  describe('for a role that manages rooms but not offices', () => {
    const asManager = { canConnect: false };

    it('links rooms to calendars without offering to disconnect the account', async () => {
      await open(connected, ROOMS, adminService(), asManager);

      expect(await screen.findByLabelText('Huddle')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /disconnect/i })).not.toBeInTheDocument();
    });

    it('says who connects the account', async () => {
      await open(null, ROOMS, adminService(), asManager);

      expect(
        screen.getByText(/Someone whose role manages offices can connect one/),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Connect Google account' }),
      ).not.toBeInTheDocument();
    });

    it('asks for the account to be connected again when Google stopped accepting it', async () => {
      await open({ ...connected, status: 'reauth_required' }, ROOMS, adminService(), asManager);

      expect(screen.getByRole('alert')).toHaveTextContent(
        'Ask someone whose role manages offices to connect the account again.',
      );
      expect(screen.queryByRole('button', { name: 'Connect again' })).not.toBeInTheDocument();
    });
  });

  describe('for a role that manages offices but not rooms', () => {
    it('connects the account, but leaves linking rooms to roles that manage them', async () => {
      const admin = adminService();
      await open(connected, ROOMS, admin, { canLink: false });

      expect(screen.getByRole('button', { name: /disconnect/i })).toBeInTheDocument();
      expect(
        screen.getByText('Someone whose role manages rooms links them to their calendars.'),
      ).toBeInTheDocument();
      expect(screen.queryByLabelText('Huddle')).not.toBeInTheDocument();
      expect(admin.listGoogleCalendars).not.toHaveBeenCalled();
    });
  });

  it('closes with Done', async () => {
    const user = userEvent.setup();
    await open(null);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Google Calendar' })).not.toBeInTheDocument(),
    );
  });
});
