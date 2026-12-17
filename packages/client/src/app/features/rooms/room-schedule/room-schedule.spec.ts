import { BreakpointObserver } from '@angular/cdk/layout';
import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { onSnapshot } from 'firebase/firestore';
import { of } from 'rxjs';
import { toast } from '@spartan-ng/brain/sonner';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import type { Booking, BookingStatus, Room } from '../../../shared/types/board';
import { UserBoardsStore } from '../../boards/data/user-boards.store';
import { OfficeStore } from '../data/office.store';
import { timeFormatter, type RoomStatus } from '../data/room-time';
import { RoomCalendar } from '../room-calendar/room-calendar';
import { RoomSchedule } from './room-schedule';

vi.mock('firebase/firestore', () => ({
  onSnapshot: vi.fn(),
  // The agenda and action item dialogs' board queries, left unanswered here.
  collection: vi.fn(() => ({ board: true })),
  query: vi.fn(() => ({ board: true })),
  orderBy: vi.fn(),
  where: vi.fn(),
}));
vi.mock('@spartan-ng/brain/sonner', () => ({ toast: { error: vi.fn() } }));

const MINUTE = 60_000;
/** 10:00 in London on Tuesday 13 October 2026. */
const NOW = Date.UTC(2026, 9, 13, 9, 0);

const room = {
  id: 'r1',
  name: 'Boardroom',
  capacity: 8,
  floor: '2nd floor',
  amenities: [],
  checkIn: { required: true, releaseAfterMinutes: 10, opensMinutesBefore: 5 },
} as unknown as Room;

const ts = (millis: number) => ({ toMillis: () => millis });

function booking(
  id: string,
  startMinutes: number,
  endMinutes: number,
  fields: {
    status?: BookingStatus;
    title?: string;
    organizer?: string;
    deadlineMinutes?: number;
    checkedIn?: boolean;
    source?: Booking['source'];
    agenda?: Booking['agenda'];
    actionItems?: Booking['actionItems'];
  } = {},
) {
  return {
    id,
    roomId: 'r1',
    title: fields.title ?? `Meeting ${id}`,
    organizer: { uid: fields.organizer ?? 'alice', name: 'Alice', email: null },
    start: ts(NOW + startMinutes * MINUTE),
    end: ts(NOW + endMinutes * MINUTE),
    updatedAt: ts(NOW),
    status: fields.status ?? 'confirmed',
    source: fields.source ?? 'board',
    checkInDeadline:
      fields.deadlineMinutes === undefined ? null : ts(NOW + fields.deadlineMinutes * MINUTE),
    checkedInAt: fields.checkedIn ? ts(NOW) : null,
    agenda: fields.agenda ?? null,
    actionItems: fields.actionItems,
  } as unknown as Booking;
}

function makeStore() {
  return {
    officeId: signal('hq'),
    roomId: signal<string | null>('r1'),
    rooms: signal<Room[] | undefined>([room]),
    today: signal('2026-10-13'),
    now: signal(NOW),
    timeZone: signal('Europe/London'),
    formatTime: signal(timeFormatter('en-US', 'Europe/London')),
    currentUserId: signal('alice'),
    canManageBookings: signal(false),
    canBook: signal(true),
    canAskGuests: signal(true),
    attendeeOptions: signal([]),
    roomStatuses: signal(
      new Map<string, RoomStatus>([['r1', { tone: 'free', label: 'Free until 11:00 AM' }]]),
    ),
    bookingsQuery: vi.fn((first: string, days: number, roomId: string) => ({
      first,
      days,
      roomId,
    })),
    bookRoom: vi.fn().mockResolvedValue('new'),
    updateBooking: vi.fn().mockResolvedValue('b1'),
    cancelBooking: vi.fn().mockResolvedValue('b1'),
    endBooking: vi.fn().mockResolvedValue('b1'),
    extendBooking: vi.fn().mockResolvedValue('b1'),
    checkIn: vi.fn().mockResolvedValue('b1'),
    setAgenda: vi.fn().mockResolvedValue('b1'),
    captureActionItems: vi.fn().mockResolvedValue('b1'),
  };
}

let emit: (bookings: Booking[]) => void;
let fail: (error: unknown) => void;

/**
 * Renders the schedule. It opens on the week's calendar; most of these tests
 * are about the day's list, so they switch to it.
 */
async function setUp(
  store = makeStore(),
  bookings?: Booking[],
  { view = 'list', phone = false }: { view?: 'list' | 'calendar'; phone?: boolean } = {},
) {
  vi.mocked(onSnapshot).mockImplementation((query: unknown, next: unknown, error?: unknown) => {
    if ((query as { board?: boolean }).board) return vi.fn();
    fail = error as (error: unknown) => void;
    emit = (list) =>
      (next as (snapshot: unknown) => void)({
        docs: list.map(({ id, ...data }) => ({ id, data: () => data })),
      });
    if (bookings) emit(bookings);
    return vi.fn();
  });
  const rendered = await render(RoomSchedule, {
    providers: [
      provideRouter([]),
      { provide: OfficeStore, useValue: store },
      { provide: FIRESTORE_DB, useValue: {} },
      { provide: UserBoardsStore, useValue: { boards: signal([]) } },
      ...(phone
        ? [
            {
              provide: BreakpointObserver,
              useValue: { observe: () => of({ matches: true }), isMatched: () => true },
            },
          ]
        : []),
    ],
  });
  const list = screen.queryByRole('button', { name: 'List' });
  if (view === 'list' && list) {
    fireEvent.click(list);
    await rendered.fixture.whenStable();
  }
  return { ...rendered, store };
}

function bookingItem(title: string): HTMLElement {
  return screen.getByText(title).closest('li') as HTMLElement;
}

describe('RoomSchedule', () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the room, its status and today's date", async () => {
    await setUp(makeStore(), []);

    expect(screen.getByRole('link', { name: 'All rooms' })).toHaveAttribute('href', '/rooms/hq');
    expect(screen.getByRole('heading', { name: 'Boardroom' })).toBeInTheDocument();
    expect(screen.getByText(/Seats 8\s+· 2nd floor/)).toBeInTheDocument();
    expect(screen.getByText('Free until 11:00 AM')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Tuesday, October 13' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Today' })).toBeDisabled();
    expect(screen.getByText('Boardroom is free all day.')).toBeInTheDocument();
  });

  it('leaves out the location and status when there are none', async () => {
    const store = makeStore();
    store.rooms.set([{ ...room, floor: null }]);
    store.roomStatuses.set(new Map());
    await setUp(store, []);

    expect(screen.getByText('Seats 8')).toBeInTheDocument();
    expect(screen.queryByText(/Free until/)).not.toBeInTheDocument();
  });

  it('shows placeholder bookings until they load', async () => {
    await setUp();

    expect(screen.getByRole('status', { name: 'Loading bookings' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Bookings' })).not.toBeInTheDocument();
    expect(screen.queryByText('Nothing booked')).not.toBeInTheDocument();
    emit([]);
    expect(await screen.findByText('Nothing booked')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading bookings' })).not.toBeInTheDocument();
  });

  it.each(['list', 'calendar'] as const)(
    "says the bookings couldn't load, not that the room is free, in the %s, and retries",
    async (view) => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      await setUp(makeStore(), undefined, { view });

      fail(new Error('unavailable'));

      expect(await screen.findByText("Couldn't load this room's bookings")).toBeInTheDocument();
      expect(screen.queryByText('Nothing booked')).not.toBeInTheDocument();
      expect(document.querySelector('app-room-calendar')).toBeNull();

      const listens = vi.mocked(onSnapshot).mock.calls.length;
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(vi.mocked(onSnapshot).mock.calls.length).toBe(listens + 1));
      expect(screen.queryByText("Couldn't load this room's bookings")).not.toBeInTheDocument();
      logged.mockRestore();
    },
  );

  it("lists the day's bookings, skipping cancelled ones and ones that ended the day before", async () => {
    await setUp(makeStore(), [
      booking('yesterday', -14 * 60, -12 * 60),
      booking('cancelled', 30, 60, { status: 'cancelled' }),
      booking('b1', 30, 90, { title: '' }),
      booking('b2', -60, -30, { status: 'ended' }),
      booking('b3', -30, -20, { status: 'released' }),
      booking('b4', 120, 180, { deadlineMinutes: 130 }),
      booking('b5', -10, 50, { checkedIn: true }),
    ]);

    const items = within(screen.getByRole('list', { name: 'Bookings' })).getAllByRole('listitem');
    expect(items).toHaveLength(5);
    expect(items[0]).toHaveTextContent('10:30 AM – 11:30 AM');
    expect(items[0]).toHaveTextContent('Untitled meeting');
    expect(items[0]).toHaveTextContent('Booked by Alice');
    expect(screen.queryByText('Meeting yesterday')).not.toBeInTheDocument();
    expect(screen.queryByText('Meeting cancelled')).not.toBeInTheDocument();
    expect(bookingItem('Meeting b2')).toHaveTextContent('Ended early');
    expect(bookingItem('Meeting b3')).toHaveTextContent('Released: nobody checked in');
    expect(bookingItem('Meeting b4')).toHaveTextContent('Needs check-in');
    expect(bookingItem('Meeting b5')).toHaveTextContent('Checked in');
  });

  it('moves between days', async () => {
    const user = userEvent.setup();
    const { store } = await setUp(makeStore(), []);
    expect(store.bookingsQuery).toHaveBeenLastCalledWith('2026-10-13', 1, 'r1');

    await user.click(screen.getByRole('button', { name: 'Next day' }));
    expect(store.bookingsQuery).toHaveBeenLastCalledWith('2026-10-14', 1, 'r1');
    expect(screen.getByRole('heading', { name: 'Wednesday, October 14' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Today' }));
    expect(store.bookingsQuery).toHaveBeenLastCalledWith('2026-10-13', 1, 'r1');

    await user.click(screen.getByRole('button', { name: 'Previous day' }));
    expect(screen.getByRole('heading', { name: 'Monday, October 12' })).toBeInTheDocument();
  });

  it('lets the organizer cancel, end and extend their bookings', async () => {
    const user = userEvent.setup();
    const { store } = await setUp(makeStore(), [booking('later', 60, 90), booking('now', -10, 20)]);

    const later = bookingItem('Meeting later');
    expect(within(later).queryByRole('button', { name: 'End now' })).not.toBeInTheDocument();
    fireEvent.click(within(later).getByRole('button', { name: 'Hold to cancel' }), { detail: 0 });
    await waitFor(() => expect(store.cancelBooking).toHaveBeenCalledWith('later'));

    const now = bookingItem('Meeting now');
    expect(within(now).queryByRole('button', { name: 'Hold to cancel' })).not.toBeInTheDocument();
    await user.click(within(now).getByRole('button', { name: 'End now' }));
    expect(store.endBooking).toHaveBeenCalledWith('now');
    await user.click(within(now).getByRole('button', { name: 'Extend 15 min' }));
    expect(store.extendBooking).toHaveBeenCalledWith('now', NOW + 35 * MINUTE);
  });

  it("only offers check-in on other people's bookings", async () => {
    const user = userEvent.setup();
    const store = makeStore();
    store.currentUserId.set('bob');
    await setUp(store, [
      booking('open', 3, 60, { deadlineMinutes: 13 }),
      booking('not-yet', 6, 60, { deadlineMinutes: 16 }),
      booking('missed', -20, 60, { deadlineMinutes: 0 }),
    ]);

    const open = bookingItem('Meeting open');
    expect(
      within(open)
        .getAllByRole('button')
        .map((button) => button.textContent?.trim()),
    ).toEqual(['Check in']);
    await user.click(within(open).getByRole('button', { name: 'Check in' }));
    expect(store.checkIn).toHaveBeenCalledWith('open');

    expect(within(bookingItem('Meeting not-yet')).queryAllByRole('button')).toHaveLength(0);
    expect(
      within(bookingItem('Meeting missed'))
        .getAllByRole('button')
        .map((button) => button.textContent?.trim()),
    ).toEqual(['Action items']);
  });

  it('leaves moving and cancelling Google meetings to Google Calendar', async () => {
    const store = makeStore();
    store.canManageBookings.set(true);
    await setUp(store, [
      booking('later', 60, 90, { source: 'google' }),
      booking('now', -10, 20, { source: 'google' }),
    ]);

    const later = bookingItem('Meeting later');
    expect(within(later).getByText('Booked by Alice in Google Calendar')).toBeInTheDocument();
    // Board keeps the agenda, so it can still be set on a meeting from Google.
    expect(
      within(later)
        .getAllByRole('button')
        .map((button) => button.textContent?.trim()),
    ).toEqual(['Agenda']);
    expect(
      within(bookingItem('Meeting now'))
        .getAllByRole('button')
        .map((button) => button.textContent?.trim()),
    ).toEqual(['End now', 'Agenda', 'Action items']);
  });

  it("doesn't offer booking to a role that can't book", async () => {
    const store = makeStore();
    store.canBook.set(false);
    await setUp(store, []);

    expect(screen.queryByRole('button', { name: 'Book' })).not.toBeInTheDocument();
  });

  it("lets a role that manages bookings change anyone's", async () => {
    const store = makeStore();
    store.currentUserId.set('admin');
    store.canManageBookings.set(true);
    await setUp(store, [booking('later', 60, 90)]);

    expect(screen.getByRole('button', { name: 'Hold to cancel' })).toBeInTheDocument();
  });

  it('shows why a change was refused and frees the buttons again', async () => {
    const user = userEvent.setup();
    const store = makeStore();
    let reject!: (reason: unknown) => void;
    store.endBooking.mockReturnValue(new Promise((_resolve, fail) => (reject = fail)));
    await setUp(store, [booking('now', -10, 20)]);

    await user.click(screen.getByRole('button', { name: 'End now' }));
    expect(screen.getByRole('button', { name: 'End now' })).toBeDisabled();
    reject({ code: 'functions/failed-precondition', message: 'This meeting is already over.' });

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This meeting is already over.'));
    expect(screen.getByRole('button', { name: 'End now' })).toBeEnabled();
  });

  it("shows a meeting's agenda and action items, and opens their dialogs", async () => {
    const user = userEvent.setup();
    const { store, fixture } = await setUp(makeStore(), [
      booking('now', -10, 50, {
        agenda: {
          boardId: 'board1',
          items: [{ taskId: 't1', title: 'Roadmap' }],
          showOnDisplay: false,
        },
        actionItems: [{ boardId: 'board1', taskId: 't9', title: 'Send the notes' }],
      }),
      booking('released', -30, -5, { status: 'released' }),
    ]);

    const now = bookingItem('Meeting now');
    expect(within(now).getByRole('list', { name: 'Agenda' })).toHaveTextContent('Roadmap');
    expect(within(now).getByRole('link', { name: 'Send the notes' })).toHaveAttribute(
      'href',
      '/board/board1',
    );
    expect(within(bookingItem('Meeting released')).queryAllByRole('button')).toHaveLength(0);

    await user.click(within(now).getByRole('button', { name: 'Agenda' }));
    expect(await screen.findByRole('heading', { name: 'Agenda' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(within(now).getByRole('button', { name: 'Action items' }));
    expect(await screen.findByRole('heading', { name: 'Action items' })).toBeInTheDocument();

    const schedule = fixture.componentInstance as unknown as {
      saveAgenda: (id: string, agenda: null) => Promise<string>;
      addActionItems: (id: string, items: unknown) => Promise<string>;
    };
    await schedule.saveAgenda('now', null);
    expect(store.setAgenda).toHaveBeenCalledWith('now', null);
    const items = { boardId: null, list: null, titles: ['Ship it'] };
    await schedule.addActionItems('now', items);
    expect(store.captureActionItems).toHaveBeenCalledWith('now', items);
  });

  it('keeps each booking busy until its own change finishes', async () => {
    const user = userEvent.setup();
    const store = makeStore();
    const finish: Record<string, () => void> = {};
    store.extendBooking.mockImplementation(
      (id: string) => new Promise((resolve) => (finish[id] = () => resolve(id))),
    );
    await setUp(store, [booking('a', -10, 20), booking('b', 30, 60)]);
    const extend = (title: string) =>
      within(bookingItem(title)).getByRole('button', { name: 'Extend 15 min' });

    await user.click(extend('Meeting a'));
    await user.click(extend('Meeting b'));
    expect(extend('Meeting a')).toBeDisabled();
    expect(extend('Meeting b')).toBeDisabled();

    finish['a']!();
    await waitFor(() => expect(extend('Meeting a')).toBeEnabled());
    expect(extend('Meeting b')).toBeDisabled();

    finish['b']!();
    await waitFor(() => expect(extend('Meeting b')).toBeEnabled());
  });

  it('stays on a day picked while a booking was being made', async () => {
    const user = userEvent.setup();
    const store = makeStore();
    let finish!: () => void;
    store.bookRoom.mockReturnValue(new Promise((resolve) => (finish = () => resolve('new'))));
    await setUp(store, []);

    await user.click(screen.getByRole('button', { name: 'Book' }));
    await user.click(await screen.findByRole('button', { name: /^Start date:/ }));
    await user.click(await screen.findByRole('gridcell', { name: '15' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Book' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Previous day' }));

    finish();
    await waitFor(() => expect(store.bookRoom).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve));
    expect(screen.getByRole('heading', { name: 'Monday, October 12' })).toBeInTheDocument();
  });

  it('suggests a time after the meetings already booked', async () => {
    const user = userEvent.setup();
    await setUp(makeStore(), [booking('b1', 0, 60), booking('b2', 60, 75)]);

    await user.click(screen.getByRole('button', { name: 'Book' }));
    expect(await screen.findByLabelText('Start time')).toHaveValue('11:15 AM');
  });

  it('suggests the next quarter hour while the bookings are still loading', async () => {
    const user = userEvent.setup();
    await setUp();

    await user.click(screen.getByRole('button', { name: 'Book' }));
    expect(await screen.findByLabelText('Start time')).toHaveValue('10:00 AM');
  });

  it('books the room and shows the day it was booked for', async () => {
    const user = userEvent.setup();
    const { store } = await setUp(makeStore(), []);

    await user.click(screen.getByRole('button', { name: 'Book' }));
    expect(await screen.findByLabelText('Start time')).toHaveValue('10:00 AM');
    await user.click(screen.getByRole('button', { name: /^Start date:/ }));
    await user.click(await screen.findByRole('gridcell', { name: '15' }));
    await user.type(screen.getByLabelText("What's it for?"), 'Offsite prep');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Book' }));

    expect(store.bookRoom).toHaveBeenCalledWith('r1', {
      title: 'Offsite prep',
      start: Date.UTC(2026, 9, 15, 9, 0),
      end: Date.UTC(2026, 9, 15, 9, 30),
    });
    expect(
      await screen.findByRole('heading', { name: 'Thursday, October 15' }),
    ).toBeInTheDocument();
  });

  it('says so when the room no longer exists', async () => {
    const store = makeStore();
    store.roomId.set(null);
    await setUp(store, []);

    expect(screen.getByText('Room not found')).toBeInTheDocument();
    expect(store.bookingsQuery).not.toHaveBeenCalled();
  });

  it('shows a placeholder room while the rooms load', async () => {
    const store = makeStore();
    store.rooms.set(undefined);
    await setUp(store, []);

    expect(screen.getByRole('status', { name: 'Loading room' })).toBeInTheDocument();
    expect(screen.queryByText('Room not found')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Boardroom' })).not.toBeInTheDocument();
  });

  describe('on the calendar', () => {
    const calendar = (fixture: ComponentFixture<RoomSchedule>): RoomCalendar =>
      fixture.debugElement.query(By.directive(RoomCalendar)).componentInstance;

    it('shows the week, a week at a time, and switches to the list', async () => {
      const user = userEvent.setup();
      const { store } = await setUp(makeStore(), [], { view: 'calendar' });

      expect(screen.getByRole('heading', { name: 'Oct 12 – 18, 2026' })).toBeInTheDocument();
      expect(store.bookingsQuery).toHaveBeenLastCalledWith('2026-10-12', 7, 'r1');
      expect(
        screen.getByRole('region', {
          name: 'Bookings from Monday, October 12 to Sunday, October 18',
        }),
      ).toBeInTheDocument();
      expect(screen.getByRole('navigation', { name: 'Choose a week' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Week' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('button', { name: 'Today' })).toBeDisabled();

      await user.click(screen.getByRole('button', { name: 'Next week' }));
      expect(store.bookingsQuery).toHaveBeenLastCalledWith('2026-10-19', 7, 'r1');
      expect(screen.getByRole('heading', { name: 'Oct 19 – 25, 2026' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Today' })).toBeEnabled();
      await user.click(screen.getByRole('button', { name: 'Previous week' }));
      await user.click(screen.getByRole('button', { name: 'Previous week' }));
      expect(screen.getByRole('heading', { name: 'Oct 5 – 11, 2026' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Today' }));

      await user.click(screen.getByRole('button', { name: 'List' }));
      expect(screen.getByRole('heading', { name: 'Tuesday, October 13' })).toBeInTheDocument();
      expect(screen.queryByRole('region')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Week' }));
      expect(screen.getByRole('region')).toBeInTheDocument();
    });

    it('shows a day at a time on a phone', async () => {
      const user = userEvent.setup();
      const { store } = await setUp(makeStore(), [], { view: 'calendar', phone: true });

      expect(screen.getByRole('button', { name: 'Calendar' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(screen.getByRole('heading', { name: 'Tuesday, October 13' })).toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Bookings on Tuesday, October 13' })).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Next day' }));
      expect(store.bookingsQuery).toHaveBeenLastCalledWith('2026-10-14', 1, 'r1');
    });

    it('books a slot picked on it', async () => {
      const user = userEvent.setup();
      const { store, fixture } = await setUp(makeStore(), [], { view: 'calendar' });

      calendar(fixture).slotPicked.emit({
        start: Date.UTC(2026, 9, 15, 13, 0),
        end: Date.UTC(2026, 9, 15, 13, 30),
      });
      expect(await screen.findByRole('heading', { name: 'Book Boardroom' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^Start date:/ })).toHaveAccessibleName(
        'Start date: Thursday, Oct 15',
      );
      expect(screen.getByLabelText('Start time')).toHaveValue('2:00 PM');
      expect(screen.getByLabelText('End time')).toHaveValue('2:30 PM');

      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Book' }));
      expect(store.bookRoom).toHaveBeenCalledWith('r1', {
        title: '',
        start: Date.UTC(2026, 9, 15, 13, 0),
        end: Date.UTC(2026, 9, 15, 13, 30),
      });
    });

    it('keeps the booking form open after the click that picked its slot', async () => {
      // Each day's column is 100px wide from x = 56, and a minute is 0.8px.
      const rect = vi
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockReturnValue({ left: 56, top: 0, width: 700, height: 1152 } as DOMRect);
      // jsdom doesn't capture pointers.
      Element.prototype.setPointerCapture = vi.fn();
      try {
        const { fixture } = await setUp(makeStore(), [], { view: 'calendar' });
        const thursday = screen.getByRole('group', { name: 'Thursday, October 15' });
        const at2pm = { clientX: 406, clientY: 14 * 60 * 0.8, pointerId: 1, button: 0 };

        // As a browser sends them: the click comes once the pointer is up.
        fireEvent.pointerDown(thursday, at2pm);
        fireEvent.pointerUp(thursday, at2pm);
        fireEvent.click(thursday, at2pm);
        await fixture.whenStable();

        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Book Boardroom' })).toBeInTheDocument();
        expect(screen.getByLabelText('Start time')).toHaveValue('2:00 PM');
      } finally {
        rect.mockRestore();
      }
    });

    it('edits a booking of yours opened on it', async () => {
      const user = userEvent.setup();
      const later = booking('later', 60, 90);
      const { store, fixture } = await setUp(makeStore(), [later], { view: 'calendar' });

      calendar(fixture).bookingOpened.emit(later);
      expect(await screen.findByRole('heading', { name: 'Edit booking' })).toBeInTheDocument();
      expect(screen.getByLabelText('Start time')).toBeEnabled();
      const title = screen.getByLabelText("What's it for?");
      await user.clear(title);
      await user.type(title, 'Retro');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(store.updateBooking).toHaveBeenCalledWith('later', {
        start: NOW + 60 * MINUTE,
        end: NOW + 90 * MINUTE,
        title: 'Retro',
      });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('cancels a booking from its dialog', async () => {
      const later = booking('later', 60, 90);
      const { store, fixture } = await setUp(makeStore(), [later], { view: 'calendar' });

      calendar(fixture).bookingOpened.emit(later);
      fireEvent.click(await screen.findByRole('button', { name: 'Hold to cancel booking' }), {
        detail: 0,
      });

      await waitFor(() => expect(store.cancelBooking).toHaveBeenCalledWith('later'));
    });

    it('keeps the start of a meeting of yours that is on now', async () => {
      const now = booking('now', -10, 20);
      const { fixture } = await setUp(makeStore(), [now], { view: 'calendar' });

      calendar(fixture).bookingOpened.emit(now);
      expect(await screen.findByLabelText('Start time')).toBeDisabled();
      expect(screen.getByLabelText('End time')).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Hold to cancel booking' })).toBeNull();
    });

    it("shows who has the room for someone else's booking", async () => {
      const store = makeStore();
      store.currentUserId.set('bob');
      const later = booking('later', 60, 90);
      const { fixture } = await setUp(store, [later], { view: 'calendar' });

      calendar(fixture).bookingOpened.emit(later);
      expect(await screen.findByRole('heading', { name: 'Meeting later' })).toBeInTheDocument();
      expect(screen.getByText('Tuesday, October 13, 11:00 AM – 11:30 AM')).toBeInTheDocument();
      expect(screen.getByText('Booked by Alice')).toBeInTheDocument();
      expect(screen.queryByLabelText('Start time')).not.toBeInTheDocument();
    });
  });
});
