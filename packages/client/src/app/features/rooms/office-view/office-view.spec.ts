import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { toast } from '@spartan-ng/brain/sonner';
import { RoomsAdminService } from '../../../core/services/rooms-admin.service';
import {
  DEFAULT_ROOM_CHECK_IN,
  DEFAULT_ROOM_WALK_UP,
  facilityOptions,
  type Booking,
  type Office,
  type OfficeFacilities,
  type OfficeRole,
  type Room,
} from '../../../shared/types/board';
import { OfficeStore, type OfficeMember } from '../data/office.store';
import type { RoomStatus } from '../data/room-time';
import { OfficeView } from './office-view';

vi.mock('@spartan-ng/brain/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const office = {
  id: 'hq',
  name: 'HQ',
  timeZone: 'Europe/London',
  ownerId: 'owner',
  memberIds: ['owner', 'member'],
  adminIds: [],
} as unknown as Office;

const room = {
  id: 'r1',
  name: 'Boardroom',
  capacity: 8,
  floor: null,
  amenities: ['display'],
  privacy: 'organizer',
  checkIn: DEFAULT_ROOM_CHECK_IN,
  walkUp: DEFAULT_ROOM_WALK_UP,
} as unknown as Room;

const members: OfficeMember[] = [
  { id: 'owner', name: 'Olive', email: 'olive@example.com', photoURL: null, role: 'owner' },
  { id: 'member', name: 'Bea', email: 'bea@example.com', photoURL: null, role: 'member' },
];

function makeStore(role: OfficeRole = 'owner', facilities: OfficeFacilities = {}) {
  return {
    office: signal<Office | null | undefined>(office),
    officeId: signal<string | null>('hq'),
    rooms: signal<Room[] | undefined>([room]),
    role: signal<OfficeRole | null>(role),
    canManage: signal(role === 'owner' || role === 'admin'),
    canManageRooms: signal(role !== 'member'),
    facilities: signal(facilities),
    facilityOptions: signal(facilityOptions(facilities)),
    members: signal(members),
    attendeeOptions: signal([]),
    currentUserId: signal<string | null>(role),
    timeZone: signal('Europe/London'),
    today: signal('2026-10-13'),
    // 10:07 in London.
    now: signal(Date.UTC(2026, 9, 13, 9, 7)),
    roomStatuses: signal(
      new Map<string, RoomStatus>([['r1', { tone: 'free', label: 'Free until 11:00 AM' }]]),
    ),
    todayBookings: signal<Booking[] | undefined>(undefined),
    bookingsUnavailable: signal(false),
    retryBookings: vi.fn(),
    bookRoom: vi.fn().mockResolvedValue('b1'),
    updateOffice: vi.fn().mockResolvedValue(undefined),
    deleteOffice: vi.fn().mockResolvedValue(undefined),
    leaveOffice: vi.fn().mockResolvedValue(undefined),
    inviteByEmail: vi.fn().mockResolvedValue('Added new@example.com to the office'),
    removeMember: vi.fn().mockResolvedValue(undefined),
    setRole: vi.fn().mockResolvedValue(undefined),
    updateFacilities: vi.fn().mockResolvedValue(undefined),
    createRoom: vi.fn().mockResolvedValue(undefined),
    updateRoom: vi.fn().mockResolvedValue(undefined),
    deleteRoom: vi.fn().mockResolvedValue(undefined),
  };
}

async function setUp(store = makeStore()) {
  const view = await render(OfficeView, {
    providers: [
      provideRouter([]),
      { provide: OfficeStore, useValue: store },
      { provide: RoomsAdminService, useValue: { createDisplayKey: vi.fn() } },
    ],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  return { ...view, store, navigate };
}

/** Assistive tech's synthetic click (detail 0) confirms a hold-to-confirm button at once. */
function confirm(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }), { detail: 0 });
}

describe('OfficeView', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows a placeholder office while it loads', async () => {
    const store = makeStore();
    store.office.set(undefined);
    await setUp(store);

    expect(screen.getByRole('status', { name: 'Loading rooms' })).toBeInTheDocument();
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.queryByText('Office not found')).not.toBeInTheDocument();
  });

  it("explains when the office doesn't exist or isn't yours", async () => {
    const store = makeStore();
    store.office.set(null);
    await setUp(store);

    expect(screen.getByText('Office not found')).toBeInTheDocument();
  });

  it('shows the office and its rooms', async () => {
    await setUp();

    expect(screen.getByRole('heading', { name: 'HQ' })).toBeInTheDocument();
    expect(screen.getByText('Europe/London')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Members (2)' })).toBeInTheDocument();
    const rooms = screen.getByRole('list', { name: 'Rooms' });
    expect(within(rooms).getByRole('heading', { name: 'Boardroom' })).toBeInTheDocument();
    expect(within(rooms).getByRole('link', { name: 'Boardroom' })).toHaveAttribute(
      'href',
      '/rooms/hq/r1',
    );
    expect(within(rooms).getByText('Free until 11:00 AM')).toBeInTheDocument();
  });

  it('books a room from its card, from the next quarter hour', async () => {
    const user = userEvent.setup();
    const { store } = await setUp();

    await user.click(screen.getByRole('button', { name: 'Book Boardroom' }));
    expect(await screen.findByRole('heading', { name: 'Book Boardroom' })).toBeInTheDocument();
    expect(screen.getByLabelText('Start time')).toHaveValue('10:15 AM');
    await user.type(screen.getByLabelText("What's it for?"), 'Standup{Enter}');

    expect(store.bookRoom).toHaveBeenCalledWith('r1', {
      title: 'Standup',
      start: Date.UTC(2026, 9, 13, 9, 15),
      end: Date.UTC(2026, 9, 13, 9, 45),
    });
  });

  it("starts a room's booking once its current meeting is over", async () => {
    const user = userEvent.setup();
    const store = makeStore();
    const meeting = (roomId: string, startHour: number, endHour: number) =>
      ({
        roomId,
        status: 'confirmed',
        start: { toMillis: () => Date.UTC(2026, 9, 13, startHour - 1) },
        end: { toMillis: () => Date.UTC(2026, 9, 13, endHour - 1) },
        checkInDeadline: null,
        checkedInAt: null,
      }) as unknown as Booking;
    // Another room's meeting doesn't move it.
    store.todayBookings.set([meeting('r1', 10, 11), meeting('r2', 11, 12)]);
    await setUp(store);

    await user.click(screen.getByRole('button', { name: 'Book Boardroom' }));
    expect(await screen.findByLabelText('Start time')).toHaveValue('11:00 AM');
    expect(screen.getByLabelText('End time')).toHaveValue('11:30 AM');
  });

  it("says rooms' status is unavailable when today's bookings can't be read, and retries", async () => {
    const store = makeStore();
    store.bookingsUnavailable.set(true);
    store.roomStatuses.set(new Map([['r1', { tone: 'unknown', label: 'Status unavailable' }]]));
    await setUp(store);

    expect(screen.getByText('Status unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/Free until/)).not.toBeInTheDocument();
    expect(screen.getByText("Couldn't load today's bookings")).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(store.retryBookings).toHaveBeenCalled();
  });

  it('shows placeholder rooms while they load, under the office', async () => {
    const store = makeStore();
    store.rooms.set(undefined);
    await setUp(store);

    expect(screen.getByRole('heading', { name: 'HQ' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Loading rooms' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Rooms' })).not.toBeInTheDocument();
    expect(screen.queryByText('No rooms yet')).not.toBeInTheDocument();
  });

  it('invites admins to add the first room', async () => {
    const store = makeStore();
    store.rooms.set([]);
    await setUp(store);

    expect(screen.getByText('No rooms yet')).toBeInTheDocument();
    expect(screen.getByText(/Add the meeting rooms in this office/)).toBeInTheDocument();
  });

  it('tells members no one has added rooms yet', async () => {
    const store = makeStore('member');
    store.rooms.set([]);
    await setUp(store);

    expect(screen.getByText(/No one has added any meeting rooms/)).toBeInTheDocument();
  });

  it('adds a room', async () => {
    const user = userEvent.setup();
    const { store } = await setUp();

    await user.click(screen.getByRole('button', { name: 'Add room' }));
    await user.type(await screen.findByLabelText('Name'), 'Focus{Enter}');

    expect(store.createRoom).toHaveBeenCalledWith(expect.objectContaining({ name: 'Focus' }));
  });

  it('edits a room', async () => {
    const user = userEvent.setup();
    const { store } = await setUp();

    await user.click(screen.getByRole('button', { name: 'Edit Boardroom' }));
    expect(await screen.findByRole('heading', { name: 'Edit room' })).toBeInTheDocument();
    const name = screen.getByLabelText('Name');
    expect(name).toHaveValue('Boardroom');
    await user.type(name, ' A{Enter}');

    expect(store.updateRoom).toHaveBeenCalledWith('r1', {
      name: 'Boardroom A',
      capacity: 8,
      floor: null,
      amenities: ['display'],
      customFacilities: [],
      privacy: 'organizer',
      checkIn: DEFAULT_ROOM_CHECK_IN,
      walkUp: DEFAULT_ROOM_WALK_UP,
    });
  });

  it("keeps a room's own facilities when editing it", async () => {
    const user = userEvent.setup();
    const store = makeStore('owner', { 'f-zoom': 'Zoom Room' });
    store.rooms.set([{ ...room, customFacilities: ['f-zoom'] } as Room]);
    await setUp(store);

    await user.click(screen.getByRole('button', { name: 'Edit Boardroom' }));
    expect(await screen.findByRole('checkbox', { name: 'Zoom Room' })).toBeChecked();
    await user.type(screen.getByLabelText('Name'), '{Enter}');

    expect(store.updateRoom).toHaveBeenCalledWith(
      'r1',
      expect.objectContaining({ customFacilities: ['f-zoom'] }),
    );
  });

  it("opens a room's door display settings, kept in step with the room", async () => {
    const user = userEvent.setup();
    const { store } = await setUp();

    await user.click(screen.getByRole('button', { name: 'Door display for Boardroom' }));

    expect(await screen.findByRole('heading', { name: 'Door display' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Display keys' })).not.toBeInTheDocument();
    store.rooms.set([
      { ...room, displayKeys: [{ id: 'k1', label: 'Frame', last4: 'k9z2' }] } as unknown as Room,
    ]);
    expect(await screen.findByText('bdk_…k9z2')).toBeInTheDocument();
  });

  it('deletes a room, reporting a failure', async () => {
    const { store } = await setUp();

    confirm('Hold to delete Boardroom');
    expect(store.deleteRoom).toHaveBeenCalledWith('r1');

    store.deleteRoom.mockRejectedValueOnce(new Error('denied'));
    confirm('Hold to delete Boardroom');
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(`Couldn't delete "Boardroom". Please try again.`),
    );
  });

  it('edits the office settings', async () => {
    const user = userEvent.setup();
    const { store } = await setUp();

    await user.click(screen.getByRole('button', { name: 'Settings' }));
    const name = await screen.findByLabelText('Name');
    expect(name).toHaveValue('HQ');
    await user.type(name, ' London{Enter}');

    expect(store.updateOffice).toHaveBeenCalledWith({
      name: 'HQ London',
      timeZone: 'Europe/London',
    });
  });

  it('manages members through the members dialog', async () => {
    const user = userEvent.setup();
    const { store } = await setUp();

    await user.click(screen.getByRole('button', { name: 'Members (2)' }));
    await user.click(await screen.findByRole('combobox', { name: 'Role for Bea' }));
    await user.click(await screen.findByRole('option', { name: 'Room manager' }));
    await user.click(screen.getByRole('button', { name: 'Remove Bea from the office' }));
    await user.type(screen.getByLabelText('Invite by email'), 'new@example.com{Enter}');

    expect(store.setRole).toHaveBeenCalledWith('member', 'roomManager');
    expect(store.removeMember).toHaveBeenCalledWith('member');
    expect(store.inviteByEmail).toHaveBeenCalledWith('new@example.com');
  });

  it('lets the owner delete the office, then goes back to the office list', async () => {
    const { store, navigate } = await setUp();

    confirm('Hold to delete office');

    expect(store.deleteOffice).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(['/rooms']));
  });

  it('stays put when deleting the office fails', async () => {
    const { store, navigate } = await setUp();
    store.deleteOffice.mockRejectedValueOnce(new Error('denied'));

    confirm('Hold to delete office');

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(`Couldn't delete "HQ". Please try again.`),
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  it('lets room managers set up rooms, but not run the office', async () => {
    await setUp(makeStore('roomManager'));

    expect(screen.getByRole('button', { name: 'Add room' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Facilities' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Boardroom' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Door display for Boardroom' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Google Calendar' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hold to leave' })).toBeInTheDocument();
  });

  it("edits the office's facilities", async () => {
    const user = userEvent.setup();
    const { store } = await setUp(makeStore('roomManager', { 'f-zoom': 'Zoom Room' }));

    await user.click(screen.getByRole('button', { name: 'Facilities' }));
    await user.click(await screen.findByRole('button', { name: 'Remove Zoom Room' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(store.updateFacilities).toHaveBeenCalledWith({ set: {}, removed: ['f-zoom'] });
  });

  describe('filters', () => {
    const rooms = [
      { ...room, id: 'r1', name: 'Boardroom', amenities: ['display'] },
      { ...room, id: 'r2', name: 'Huddle', amenities: [], customFacilities: ['f-zoom'] },
      { ...room, id: 'r3', name: 'Focus', amenities: ['display'], customFacilities: ['f-zoom'] },
    ] as Room[];

    async function filtered() {
      const store = makeStore('member', { 'f-zoom': 'Zoom Room', 'f-tv': 'Big TV' });
      store.rooms.set(rooms);
      store.roomStatuses.set(
        new Map<string, RoomStatus>([
          ['r1', { tone: 'free', label: 'Free' }],
          ['r2', { tone: 'busy', label: 'Busy' }],
          ['r3', { tone: 'free', label: 'Free' }],
        ]),
      );
      await setUp(store);
      return store;
    }

    const shown = () =>
      within(screen.getByRole('list', { name: 'Rooms' }))
        .getAllByRole('heading')
        .map((heading) => heading.textContent?.trim());

    it('offers only the facilities some room has', async () => {
      await filtered();

      const filters = within(screen.getByRole('group', { name: 'Filter rooms' }));
      expect(filters.getAllByRole('button').map((button) => button.textContent?.trim())).toEqual([
        'Free now',
        'Display',
        'Zoom Room',
      ]);
    });

    it('shows only rooms with everything picked, and free now if asked', async () => {
      const user = userEvent.setup();
      await filtered();

      await user.click(screen.getByRole('button', { name: 'Zoom Room' }));
      expect(shown()).toEqual(['Huddle', 'Focus']);
      await user.click(screen.getByRole('button', { name: 'Free now' }));
      expect(shown()).toEqual(['Focus']);
      await user.click(screen.getByRole('button', { name: 'Zoom Room' }));
      expect(shown()).toEqual(['Boardroom', 'Focus']);
    });

    it('drops a picked facility once no room has it, keeping Free now', async () => {
      const user = userEvent.setup();
      const store = await filtered();

      await user.click(screen.getByRole('button', { name: 'Zoom Room' }));
      await user.click(screen.getByRole('button', { name: 'Free now' }));
      expect(shown()).toEqual(['Focus']);
      // Zoom Room is removed from the office, and so from every room.
      store.rooms.set(rooms.map((each) => ({ ...each, customFacilities: [] })));
      await screen.findByRole('heading', { name: 'Boardroom' });

      expect(screen.queryByRole('button', { name: 'Zoom Room' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Free now' })).toHaveAttribute('data-state', 'on');
      expect(shown()).toEqual(['Boardroom', 'Focus']);

      // The next pick forgets it, so it isn't picked if a room gets it again.
      await user.click(screen.getByRole('button', { name: 'Free now' }));
      store.rooms.set(rooms);
      const zoom = await screen.findByRole('button', { name: 'Zoom Room' });
      expect(zoom).toHaveAttribute('data-state', 'off');
      expect(shown()).toEqual(['Boardroom', 'Huddle', 'Focus']);
    });

    it('says when no room matches, and clears the filters', async () => {
      const user = userEvent.setup();
      const store = await filtered();
      store.roomStatuses.set(new Map());

      await user.click(screen.getByRole('button', { name: 'Free now' }));
      expect(screen.getByText('No rooms match')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Clear filters' }));
      expect(shown()).toEqual(['Boardroom', 'Huddle', 'Focus']);
    });
  });

  it('gives members a read-only view they can leave', async () => {
    const { store, navigate } = await setUp(makeStore('member'));

    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add room' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Facilities' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument();

    confirm('Hold to leave');

    expect(store.leaveOffice).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(['/rooms']));
  });

  it('stays put when leaving fails', async () => {
    const store = makeStore('admin');
    store.leaveOffice.mockRejectedValueOnce(new Error('denied'));
    const { navigate } = await setUp(store);

    confirm('Hold to leave');

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(`Couldn't leave "HQ". Please try again.`),
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  describe('Google Calendar', () => {
    function googleAdmin() {
      return {
        createDisplayKey: vi.fn(),
        startGoogleConnect: vi.fn(),
        listGoogleCalendars: vi.fn().mockResolvedValue([]),
      };
    }

    it('lets admins open the Google Calendar settings', async () => {
      const user = userEvent.setup();
      await setUp(makeStore('admin'));

      await user.click(screen.getByRole('button', { name: 'Google Calendar' }));

      expect(await screen.findByRole('heading', { name: 'Google Calendar' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Connect Google account' })).toBeInTheDocument();
    });

    it("doesn't offer them to members", async () => {
      await setUp(makeStore('member'));
      expect(screen.queryByRole('button', { name: 'Google Calendar' })).not.toBeInTheDocument();
    });

    it("lets room managers link rooms once there's an account, but not connect one", async () => {
      const user = userEvent.setup();
      const store = makeStore('roomManager');
      store.office.set({
        ...office,
        google: { email: 'rooms@example.com', status: 'connected' },
      } as unknown as Office);
      await setUp(store);

      await user.click(screen.getByRole('button', { name: 'Google Calendar' }));

      expect(await screen.findByText('rooms@example.com')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /disconnect/i })).not.toBeInTheDocument();
    });

    /** Opens the office the way Google returns an admin to it. */
    async function returnFromGoogle(outcome: string, store = makeStore()) {
      TestBed.configureTestingModule({
        providers: [
          provideRouter([{ path: 'rooms/:officeId', component: OfficeView }]),
          { provide: OfficeStore, useValue: store },
          { provide: RoomsAdminService, useValue: googleAdmin() },
        ],
      });
      const harness = await RouterTestingHarness.create();
      await harness.navigateByUrl(`/rooms/hq?google=${outcome}`);
      await harness.fixture.whenStable();
      return TestBed.inject(Router);
    }

    it('confirms a connected account, opens the settings, and tidies the address', async () => {
      const store = makeStore();
      store.office.set({
        ...office,
        google: { email: 'rooms@example.com', status: 'connected' },
      } as unknown as Office);
      const router = await returnFromGoogle('connected', store);

      expect(toast.success).toHaveBeenCalledWith(
        "Google account connected. Choose each room's calendar.",
      );
      expect(await screen.findByRole('heading', { name: 'Google Calendar' })).toBeInTheDocument();
      expect(screen.getByText('rooms@example.com')).toBeInTheDocument();
      await waitFor(() => expect(router.url).toBe('/rooms/hq'));
    });

    it('opens the settings once the office has loaded', async () => {
      const store = makeStore();
      store.office.set(undefined);
      await returnFromGoogle('connected', store);

      expect(toast.success).toHaveBeenCalledWith(
        "Google account connected. Choose each room's calendar.",
      );
      expect(screen.queryByRole('heading', { name: 'Google Calendar' })).not.toBeInTheDocument();

      store.office.set({
        ...office,
        google: { email: 'rooms@example.com', status: 'connected' },
      } as unknown as Office);
      expect(await screen.findByRole('heading', { name: 'Google Calendar' })).toBeInTheDocument();
      expect(screen.getByText('rooms@example.com')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Connect Google account' }),
      ).not.toBeInTheDocument();
    });

    it.each([
      ['denied', "The Google account wasn't connected: Google says access wasn't allowed."],
      [
        'scopes',
        'Board needs to see and edit calendar events and see your calendar list. Connect again and leave those boxes ticked.',
      ],
      ['expired', 'That sign-in took too long, or was already used. Try connecting again.'],
      ['forbidden', 'Only office admins can connect a Google account.'],
      ['error', "Couldn't connect the Google account. Please try again."],
      ['made-up', "Couldn't connect the Google account. Please try again."],
    ])('explains a %s return', async (outcome, message) => {
      const router = await returnFromGoogle(outcome);

      expect(toast.error).toHaveBeenCalledWith(message);
      expect(screen.queryByRole('heading', { name: 'Google Calendar' })).not.toBeInTheDocument();
      await waitFor(() => expect(router.url).toBe('/rooms/hq'));
    });
  });
});
