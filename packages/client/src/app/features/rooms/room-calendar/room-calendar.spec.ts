import { signal } from '@angular/core';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { toast } from '@spartan-ng/brain/sonner';
import type { Booking, BookingStatus } from '../../../shared/types/board';
import { OfficeStore } from '../data/office.store';
import { timeFormatter } from '../data/room-time';
import { HOLD_MS, RoomCalendar } from './room-calendar';

vi.mock('@spartan-ng/brain/sonner', () => ({ toast: { error: vi.fn() } }));

/** London wall-clock time on a day in October 2026, on summer time (UTC+1). */
const at = (day: number, hour: number, minute = 0) => Date.UTC(2026, 9, day, hour - 1, minute);
/** 10:00 on Tuesday 13 October 2026. */
const NOW = at(13, 10);
const WEEK = [
  '2026-10-12',
  '2026-10-13',
  '2026-10-14',
  '2026-10-15',
  '2026-10-16',
  '2026-10-17',
  '2026-10-18',
];

const ts = (millis: number) => ({ toMillis: () => millis });

function booking(
  id: string,
  start: number,
  end: number,
  fields: {
    status?: BookingStatus;
    title?: string;
    organizer?: string;
    source?: Booking['source'];
    version?: number;
  } = {},
): Booking {
  const organizer = fields.organizer ?? 'alice';
  return {
    id,
    roomId: 'r1',
    title: fields.title ?? `Meeting ${id}`,
    organizer: { uid: organizer, name: organizer === 'alice' ? 'Alice' : 'Bob', email: null },
    start: ts(start),
    end: ts(end),
    status: fields.status ?? 'confirmed',
    source: fields.source ?? 'board',
    updatedAt: ts(fields.version ?? 1),
  } as unknown as Booking;
}

const mine = booking('mine', at(14, 9), at(14, 10));
const theirs = booking('theirs', at(14, 11), at(14, 12), { organizer: 'bob' });
const started = booking('now', at(13, 9, 30), at(13, 10, 30));
/** Drawn at the least height a booking takes, which reaches past its quarter hour, to 4:23 PM. */
const short = booking('short', at(15, 16), at(15, 16, 15));

function makeStore() {
  return {
    today: signal('2026-10-13'),
    now: signal(NOW),
    timeZone: signal('Europe/London'),
    formatTime: signal(timeFormatter('en-US', 'Europe/London')),
    currentUserId: signal('alice'),
    canManageBookings: signal(false),
    canBook: signal(true),
    updateBooking: vi.fn().mockResolvedValue('mine'),
  };
}

/** The grid is 700px wide from x = 56, so each day's column is 100px; a minute is 0.8px. */
const x = (column: number) => 56 + column * 100 + 50;
const y = (hour: number, minute = 0) => (hour * 60 + minute) * 0.8;
const pointer = (column: number, hour: number, minute = 0, init: PointerEventInit = {}) => ({
  clientX: x(column),
  clientY: y(hour, minute),
  pointerId: 1,
  button: 0,
  ...init,
});

async function setUp(
  bookings: readonly Booking[] | 'loading' = [mine, theirs, started],
  {
    store = makeStore(),
    days = WEEK,
  }: { store?: ReturnType<typeof makeStore>; days?: string[] } = {},
) {
  const slotPicked = vi.fn();
  const bookingOpened = vi.fn();
  const view = await render(RoomCalendar, {
    inputs: { days, bookings: bookings === 'loading' ? undefined : bookings },
    on: { slotPicked, bookingOpened },
    providers: [{ provide: OfficeStore, useValue: store }],
  });
  const setBookings = async (list: readonly Booking[]) => {
    view.fixture.componentRef.setInput('bookings', list);
    await view.fixture.whenStable();
  };
  return { ...view, store, slotPicked, bookingOpened, setBookings };
}

const day = (name: string) => screen.getByRole('group', { name });
const block = (id: string) => screen.getByRole('button', { name: new RegExp(`^Meeting ${id},`) });
const ghost = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-ghost]');
/** What a click would book, drawn under the mouse or a press. */
const slotGhost = () => document.querySelector<HTMLElement>('[data-slot-ghost]');
/** The grid of days, with the hours down its side. */
const grid = () => day('Monday, October 12').parentElement!;

/** Presses on `target` at the first point and moves to the second, as a mouse would. */
function drag(
  target: Element,
  from: Parameters<typeof pointer>,
  to: Parameters<typeof pointer>,
): void {
  fireEvent.pointerDown(target, pointer(...from));
  fireEvent.pointerMove(target, pointer(...to));
}

describe('RoomCalendar', () => {
  let rect: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 56, top: 0, width: 700, height: 1152 } as DOMRect);
    // jsdom doesn't capture pointers.
    Element.prototype.setPointerCapture = vi.fn();
  });

  afterEach(() => rect.mockRestore());

  it('shows the week with today marked, the time now, and what has gone by', async () => {
    const { container } = await setUp([]);

    expect(
      screen.getByRole('region', {
        name: 'Bookings from Monday, October 12 to Sunday, October 18',
      }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('group')).toHaveLength(7);
    const today = container.querySelector('[aria-current="date"]');
    expect(today).toHaveTextContent('Tue');
    expect(today).toHaveTextContent('13');
    expect(screen.getAllByText(/^\d{1,2} (AM|PM)$/)).toHaveLength(23);

    const now = container.querySelectorAll<HTMLElement>('[data-now]');
    expect(now).toHaveLength(1);
    expect(day('Tuesday, October 13')).toContainElement(now[0]!);
    expect(now[0]!.style.top).toBe('480px');

    const past = (name: string) =>
      day(name).querySelector<HTMLElement>(':scope > .pointer-events-none:not([data-now])');
    expect(past('Monday, October 12')!.style.height).toBe('1152px');
    expect(past('Tuesday, October 13')!.style.height).toBe('480px');
    expect(past('Wednesday, October 14')).toBeNull();
    // Opens an hour and a half before now.
    expect(screen.getByRole('region').scrollTop).toBe(408);
  });

  it('shows a day on its own, opening on the morning', async () => {
    const { container } = await setUp([], { days: ['2026-10-14'] });

    expect(screen.getByRole('region', { name: 'Bookings on Wednesday, October 14' })).toBeVisible();
    expect(screen.getAllByRole('group')).toHaveLength(1);
    expect(container.querySelector('[data-now]')).toBeNull();
    expect(screen.getByRole('region').scrollTop).toBe(384);
  });

  it('shows a spinner until the bookings load, over the calendar however far it has scrolled', async () => {
    const { container, setBookings } = await setUp('loading');

    const spinner = container.querySelector('hlm-spinner');
    expect(spinner).toBeInTheDocument();
    // The calendar opens scrolled to the working day: in it, the spinner would sit out of view.
    expect(screen.getByRole('region')).not.toContainElement(spinner as HTMLElement);
    await setBookings([]);
    expect(container.querySelector('hlm-spinner')).toBeNull();
  });

  it('draws each booking in its day, set apart by whose it is and whether it is over', async () => {
    await setUp([
      mine,
      theirs,
      started,
      booking('google', at(15, 9), at(15, 10), { source: 'google', organizer: 'bob' }),
      booking('ended', at(13, 8), at(13, 9), { status: 'ended' }),
      booking('cancelled', at(16, 9), at(16, 10), { status: 'cancelled' }),
      booking('released', at(12, 9), at(12, 10), { status: 'released' }),
      booking('untitled', at(16, 9), at(16, 9, 30), { title: '' }),
    ]);

    expect(
      within(day('Wednesday, October 14')).getByRole('button', { name: /^Meeting mine,/ }),
    ).toBeInTheDocument();
    expect(block('mine')).toHaveAccessibleName('Meeting mine, 9:00 AM – 10:00 AM, booked by Alice');
    expect(block('mine')).toHaveClass('bg-primary', 'cursor-grab', 'flex-col');
    expect(block('mine').style.top).toBe('433px');
    expect(block('mine').style.height).toBe('46px');
    expect(block('mine').querySelector('[data-edge="start"]')).toBeInTheDocument();
    expect(block('mine').querySelector('[data-edge="end"]')).toBeInTheDocument();

    expect(block('theirs')).toHaveClass('bg-primary/15');
    expect(block('theirs')).not.toHaveClass('cursor-grab');
    expect(block('theirs').querySelector('[data-edge]')).toBeNull();

    // A meeting on now keeps its start, but its end can still be pulled.
    expect(block('now').querySelector('[data-edge="start"]')).toBeNull();
    expect(block('now').querySelector('[data-edge="end"]')).toBeInTheDocument();
    expect(block('now')).not.toHaveClass('cursor-grab');

    expect(block('google')).toHaveAccessibleName(
      'Meeting google, 9:00 AM – 10:00 AM, from Google Calendar',
    );
    expect(block('google')).toHaveClass('bg-muted', 'border');
    expect(block('ended')).toHaveClass('bg-muted', 'text-muted-foreground');
    expect(block('ended').querySelector('[data-edge]')).toBeNull();

    const untitled = screen.getByRole('button', {
      name: 'Untitled meeting, 9:00 AM – 9:30 AM, booked by Alice',
    });
    expect(untitled).toHaveClass('items-center');
    expect(untitled).not.toHaveClass('flex-col');

    expect(screen.queryByRole('button', { name: /^Meeting (cancelled|released),/ })).toBeNull();
  });

  it('splits a booking over midnight, with an edge to pull at each end', async () => {
    await setUp([booking('late', at(14, 22), at(15, 2))]);

    const [first, second] = screen.getAllByRole('button', { name: /^Meeting late,/ });
    expect(day('Wednesday, October 14')).toContainElement(first!);
    expect(day('Thursday, October 15')).toContainElement(second!);
    expect(first!.querySelector('[data-edge="start"]')).toBeInTheDocument();
    expect(first!.querySelector('[data-edge="end"]')).toBeNull();
    expect(second!.querySelector('[data-edge="start"]')).toBeNull();
    expect(second!.querySelector('[data-edge="end"]')).toBeInTheDocument();
  });

  it('puts overlapping meetings side by side', async () => {
    await setUp([
      booking('a', at(15, 9), at(15, 10), { source: 'google' }),
      booking('b', at(15, 9, 30), at(15, 11), { source: 'google' }),
    ]);

    expect(block('a').style.left).toBe('calc(0% + 2px)');
    expect(block('b').style.left).toBe('calc(50% + 2px)');
    expect(block('b').style.width).toBe('calc(50% - 6px)');
  });

  it('books a slot clicked, from the quarter hour', async () => {
    const { slotPicked } = await setUp([]);

    fireEvent.pointerDown(day('Thursday, October 15'), pointer(3, 14, 7));
    fireEvent.pointerUp(day('Thursday, October 15'), pointer(3, 14, 7));
    // Not until the click that follows: the booking form would take it for a click outside, and close.
    expect(slotPicked).not.toHaveBeenCalled();
    fireEvent.click(day('Thursday, October 15'), pointer(3, 14, 7));

    expect(slotPicked).toHaveBeenCalledOnce();
    expect(slotPicked).toHaveBeenCalledWith({ start: at(15, 14), end: at(15, 14, 30) });
    expect(Element.prototype.setPointerCapture).toHaveBeenCalledWith(1);

    // A click with no press on the calendar before it books nothing.
    fireEvent.click(day('Thursday, October 15'), pointer(3, 14, 7));
    expect(slotPicked).toHaveBeenCalledOnce();
  });

  it('forgets a slot whose click never came once a booking is pressed', async () => {
    const { slotPicked, bookingOpened } = await setUp();

    fireEvent.pointerDown(day('Thursday, October 15'), pointer(3, 14));
    fireEvent.pointerUp(day('Thursday, October 15'), pointer(3, 14));
    fireEvent.pointerDown(block('mine'), pointer(2, 9, 10));
    fireEvent.pointerUp(block('mine'), pointer(2, 9, 10));
    fireEvent.click(block('mine'));

    expect(bookingOpened).toHaveBeenCalledWith(mine);
    expect(slotPicked).not.toHaveBeenCalled();
  });

  it("can't book the past, and books a slot under way from now", async () => {
    const store = makeStore();
    store.now.set(at(13, 10, 5));
    const { slotPicked } = await setUp([], { store });
    const click = (target: Element, at: ReturnType<typeof pointer>) => {
      fireEvent.pointerDown(target, at);
      fireEvent.pointerUp(target, at);
      fireEvent.click(target, at);
    };

    // A day gone by, or the quarter hour before now, though the half hour from it runs past now.
    click(day('Monday, October 12'), pointer(0, 9));
    expect(slotGhost()).toBeNull();
    click(day('Tuesday, October 13'), pointer(1, 9, 50));
    expect(slotPicked).not.toHaveBeenCalled();
    expect(Element.prototype.setPointerCapture).not.toHaveBeenCalled();

    click(day('Tuesday, October 13'), pointer(1, 10, 2));
    expect(slotPicked).toHaveBeenCalledWith({ start: at(13, 10, 5), end: at(13, 10, 30) });
  });

  it('ignores a right click', async () => {
    const { slotPicked, bookingOpened } = await setUp();

    fireEvent.pointerDown(day('Thursday, October 15'), pointer(3, 14, 0, { button: 2 }));
    fireEvent.pointerUp(day('Thursday, October 15'), pointer(3, 14, 0, { button: 2 }));
    fireEvent.pointerDown(block('mine'), pointer(2, 9, 10, { button: 2 }));
    fireEvent.pointerMove(block('mine'), pointer(4, 11, 10, { button: 2 }));
    fireEvent.pointerUp(block('mine'), pointer(4, 11, 10, { button: 2 }));

    expect(slotPicked).not.toHaveBeenCalled();
    expect(bookingOpened).not.toHaveBeenCalled();
  });

  it('books the time dragged out', async () => {
    const { slotPicked } = await setUp([]);
    const thursday = day('Thursday, October 15');

    drag(thursday, [3, 13], [3, 14, 20]);
    expect(within(thursday).getByText('1:00 PM – 2:30 PM')).toBeInTheDocument();
    expect(within(thursday).getByText('1 hr 30 min')).toBeInTheDocument();
    expect(within(day('Friday, October 16')).queryByText(/PM – /)).toBeNull();
    fireEvent.pointerUp(thursday, pointer(3, 14, 20));
    fireEvent.click(thursday, pointer(3, 14, 20));

    expect(slotPicked).toHaveBeenCalledWith({ start: at(15, 13), end: at(15, 14, 30) });
    expect(within(thursday).queryByText('1:00 PM – 2:30 PM')).toBeNull();
  });

  it("offers nothing to book to a role that can't book, but still opens bookings", async () => {
    const store = makeStore();
    store.canBook.set(false);
    const { slotPicked, bookingOpened } = await setUp([mine], { store });
    const thursday = day('Thursday, October 15');

    fireEvent.pointerMove(thursday, pointer(3, 14, 7));
    expect(slotGhost()).toBeNull();
    expect(thursday).not.toHaveClass('cursor-pointer');
    fireEvent.pointerDown(thursday, pointer(3, 14, 7));
    fireEvent.pointerUp(thursday, pointer(3, 14, 7));
    fireEvent.click(thursday, pointer(3, 14, 7));
    expect(slotPicked).not.toHaveBeenCalled();

    fireEvent.click(block('mine'));
    expect(bookingOpened).toHaveBeenCalledWith(mine);
  });

  it('shows what a click books under the mouse, where there is something to book', async () => {
    await setUp([mine, theirs, started, short]);
    const thursday = day('Thursday, October 15');

    fireEvent.pointerMove(thursday, pointer(3, 14, 7));
    expect(within(thursday).getByText('2:00 PM')).toBeInTheDocument();
    expect(slotGhost()).toHaveStyle({ top: '672px', height: '24px' });
    expect(slotGhost()).not.toHaveClass('bg-primary/15');
    expect(thursday).toHaveClass('cursor-pointer');

    // Cut short by the next meeting.
    fireEvent.pointerMove(day('Wednesday, October 14'), pointer(2, 10, 50));
    expect(slotGhost()).toHaveTextContent('10:45 AM');
    expect(slotGhost()).toHaveStyle({ top: '516px', height: '12px' });
    expect(thursday).not.toHaveClass('cursor-pointer');

    // Nothing in the past, on a booking, over the hours down the side, or for a touch. Nor over
    // the bottom of a short booking, drawn over free time, where a click opens the booking.
    const nowhere = [
      [day('Monday, October 12'), pointer(0, 14)],
      [block('mine'), pointer(2, 9, 30)],
      [block('short'), pointer(3, 16, 20)],
      [grid().firstElementChild!, pointer(0, 14)],
      [thursday, pointer(3, 14, 0, { pointerType: 'touch' })],
    ] as const;
    for (const [target, at] of nowhere) {
      fireEvent.pointerMove(thursday, pointer(3, 14, 7));
      expect(slotGhost()).not.toBeNull();
      fireEvent.pointerMove(target, at);
      expect(slotGhost()).toBeNull();
    }

    fireEvent.pointerMove(thursday, pointer(3, 14, 7));
    fireEvent.pointerLeave(grid());
    expect(slotGhost()).toBeNull();
  });

  it('presses in the slot pressed, then shows the time dragged out and how long it is', async () => {
    await setUp([]);
    const thursday = day('Thursday, October 15');

    fireEvent.pointerMove(thursday, pointer(3, 14, 7));
    fireEvent.pointerDown(thursday, pointer(3, 14, 7));
    expect(slotGhost()).toHaveClass('bg-primary/15');
    expect(slotGhost()).toHaveTextContent('2:00 PM');
    expect(grid()).not.toHaveClass('cursor-ns-resize');

    fireEvent.pointerMove(thursday, pointer(3, 14, 20));
    expect(slotGhost()).toBeNull();
    expect(within(thursday).getByText('2:00 PM – 2:30 PM · 30 min')).toBeInTheDocument();
    expect(grid()).toHaveClass('cursor-ns-resize');

    fireEvent.pointerMove(thursday, pointer(3, 15, 40));
    expect(within(thursday).getByText('2:00 PM – 3:45 PM')).toBeInTheDocument();
    expect(within(thursday).getByText('1 hr 45 min')).toBeInTheDocument();
    fireEvent.pointerUp(thursday, pointer(3, 15, 40));
    expect(grid()).not.toHaveClass('cursor-ns-resize');
  });

  it('stops a slot dragged out at the next booking', async () => {
    const { slotPicked } = await setUp();
    const wednesday = day('Wednesday, October 14');

    drag(wednesday, [2, 10], [2, 13]);
    expect(within(wednesday).getByText('10:00 AM – 11:00 AM')).toBeInTheDocument();
    expect(within(wednesday).getByText('1 hr')).toBeInTheDocument();
    fireEvent.pointerUp(wednesday, pointer(2, 13));
    fireEvent.click(wednesday, pointer(2, 13));

    expect(slotPicked).toHaveBeenCalledWith({ start: at(14, 10), end: at(14, 11) });
  });

  it('grabs a booking moved, and says how long it is while an edge is pulled', async () => {
    await setUp();

    // A press on a booking takes over from the hover.
    fireEvent.pointerMove(day('Thursday, October 15'), pointer(3, 14));
    fireEvent.pointerDown(block('mine'), pointer(2, 9, 10));
    expect(slotGhost()).toBeNull();
    fireEvent.pointerMove(block('mine'), pointer(3, 13, 10));
    expect(grid()).toHaveClass('cursor-grabbing');
    // Where it was keeps no grips to pull.
    for (const grip of block('mine').querySelectorAll('[data-edge] > span')) {
      expect(grip).not.toHaveClass('group-hover:opacity-60');
    }
    expect(ghost(document.body)).toHaveTextContent('1:00 PM – 2:00 PM');
    expect(ghost(document.body)).not.toHaveTextContent('hr');
    fireEvent.pointerCancel(block('mine'), pointer(3, 13, 10));
    expect(grid()).not.toHaveClass('cursor-grabbing');

    const end = block('mine').querySelector('[data-edge="end"]')!;
    expect(end.firstElementChild).toHaveClass('group-hover:opacity-60');
    drag(end, [2, 10], [2, 10, 45]);
    expect(grid()).toHaveClass('cursor-ns-resize');
    expect(ghost(document.body)).toHaveTextContent('1 hr 45 min');
  });

  it('keeps a hover and a drag on the grid as the calendar scrolls under the pointer', async () => {
    const { slotPicked } = await setUp([short]);
    const region = screen.getByRole('region');
    const thursday = day('Thursday, October 15');
    // What's under the pointer, as jsdom can't tell.
    const under = vi.fn<Document['elementFromPoint']>(() => thursday);
    document.elementFromPoint = under;
    const scrollBy = (top: number) => {
      rect.mockReturnValue({ left: 56, top, width: 700, height: 1152 } as DOMRect);
      fireEvent.scroll(region);
    };

    // Before the pointer comes, a scroll changes nothing.
    scrollBy(0);
    expect(slotGhost()).toBeNull();

    // An hour down, the pointer that was over 2 PM is over 3 PM.
    fireEvent.pointerMove(thursday, pointer(3, 14, 7));
    scrollBy(-48);
    expect(slotGhost()).toHaveTextContent('3:00 PM');
    expect(under).toHaveBeenLastCalledWith(x(3), y(14, 7));
    // A booking scrolled in under it hides it, even over the bottom of a short
    // one at 4:20 PM, drawn over free time; once the booking has gone by, it's back.
    under.mockReturnValueOnce(block('short'));
    scrollBy(-106.4);
    expect(slotGhost()).toBeNull();
    scrollBy(-160);
    expect(slotGhost()).toHaveTextContent('5:15 PM');
    // Off the page, over nothing, there's none.
    under.mockReturnValueOnce(null);
    scrollBy(-48);
    expect(slotGhost()).toBeNull();

    scrollBy(0);
    drag(thursday, [3, 13], [3, 14, 20]);
    scrollBy(-48);
    expect(within(thursday).getByText('1:00 PM – 3:30 PM')).toBeInTheDocument();
    fireEvent.pointerUp(thursday, pointer(3, 14, 20));
    fireEvent.click(thursday, pointer(3, 14, 20));
    expect(slotPicked).toHaveBeenCalledWith({ start: at(15, 13), end: at(15, 15, 30) });
  });

  it('scrolls while a drag is near the top or bottom, faster nearer the edge', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    try {
      await setUp([]);
      const region = screen.getByRole('region');
      const header = region.firstElementChild;
      // The days' headings end 60px down; the calendar runs past the bottom of the 768px window.
      rect.mockImplementation(function (this: HTMLElement) {
        if (this === region) return { top: 0, bottom: 2000 } as DOMRect;
        if (this === header) return { bottom: 60 } as DOMRect;
        return { left: 56, top: 0, width: 700, height: 1152 } as DOMRect;
      });
      const thursday = day('Thursday, October 15');
      const toY = (clientY: number) =>
        fireEvent.pointerMove(thursday, { ...pointer(3, 14), clientY });
      const start = region.scrollTop;
      const scrolled = () => region.scrollTop - start;

      fireEvent.pointerDown(thursday, pointer(3, 14));
      toY(700);
      vi.advanceTimersToNextFrame();
      expect(scrolled()).toBe(0);

      // Halfway into the 40px at the bottom of the window.
      toY(748);
      vi.advanceTimersToNextFrame();
      expect(scrolled()).toBe(4);
      // Past it, as fast as it goes.
      toY(900);
      vi.advanceTimersToNextFrame();
      expect(scrolled()).toBe(12);
      // Up near the headings, the other way.
      toY(70);
      vi.advanceTimersToNextFrame();
      expect(scrolled()).toBe(6);
      // Away from the edges, it stops.
      toY(400);
      vi.advanceTimersToNextFrame();
      vi.advanceTimersToNextFrame();
      expect(scrolled()).toBe(6);

      // So does letting go, or Escape.
      toY(748);
      fireEvent.pointerUp(thursday, { ...pointer(3, 14), clientY: 748 });
      vi.advanceTimersToNextFrame();
      expect(scrolled()).toBe(6);
      fireEvent.pointerDown(thursday, pointer(3, 14));
      toY(748);
      fireEvent.keyDown(document, { key: 'Escape' });
      vi.advanceTimersToNextFrame();
      expect(scrolled()).toBe(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a pointer off the grid inside it', async () => {
    const { slotPicked } = await setUp([]);

    fireEvent.pointerDown(day('Sunday, October 18'), { clientX: 2000, clientY: -40, pointerId: 1 });
    fireEvent.pointerUp(day('Sunday, October 18'), { clientX: 2000, clientY: -40, pointerId: 1 });
    fireEvent.click(day('Sunday, October 18'), { clientX: 2000, clientY: -40 });

    expect(slotPicked).toHaveBeenCalledWith({ start: at(18, 0), end: at(18, 0, 30) });
  });

  it("copes with a grid that hasn't been laid out", async () => {
    rect.mockReturnValue({ left: 0, top: 0, width: 0, height: 0 } as DOMRect);
    const { slotPicked } = await setUp([], { days: ['2026-10-14'] });

    fireEvent.pointerDown(day('Wednesday, October 14'), { clientX: 30, clientY: 0, pointerId: 1 });
    fireEvent.pointerUp(day('Wednesday, October 14'), { clientX: 30, clientY: 0, pointerId: 1 });
    fireEvent.click(day('Wednesday, October 14'), { clientX: 30, clientY: 0 });

    expect(slotPicked).toHaveBeenCalledWith({ start: at(14, 0), end: at(14, 0, 30) });
  });

  it("opens a booking clicked, including one that can't be moved", async () => {
    const user = userEvent.setup();
    const { bookingOpened } = await setUp();

    await user.click(block('mine'));
    expect(bookingOpened).toHaveBeenLastCalledWith(mine);

    await user.click(block('theirs'));
    expect(bookingOpened).toHaveBeenLastCalledWith(theirs);

    // Dragging the middle of a meeting on now does nothing; a click still opens it.
    drag(block('now'), [1, 9, 40], [3, 9, 40]);
    expect(ghost(document.body)).toBeNull();
    fireEvent.pointerUp(block('now'), pointer(3, 9, 40));
    fireEvent.click(block('now'));
    expect(bookingOpened).toHaveBeenLastCalledWith(started);
  });

  it("moves a booking dragged to another day and time, showing where it's going", async () => {
    const store = makeStore();
    let finish!: () => void;
    store.updateBooking.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const { container, bookingOpened, setBookings } = await setUp([mine, theirs], { store });

    drag(block('mine'), [2, 9, 10], [4, 11, 10]);
    expect(day('Friday, October 16')).toContainElement(ghost(container));
    expect(ghost(container)).toHaveTextContent('Meeting mine');
    expect(ghost(container)).toHaveTextContent('11:00 AM – 12:00 PM');
    expect(ghost(container)).toHaveClass('ring-2');
    expect(ghost(container)).not.toHaveClass('text-destructive');
    // Where it was, outlined.
    expect(block('mine')).toHaveClass('border-dashed');

    fireEvent.pointerUp(block('mine'), pointer(4, 11, 10));
    // The click that ends the drag doesn't open it.
    fireEvent.click(block('mine'));
    expect(bookingOpened).not.toHaveBeenCalled();

    expect(store.updateBooking).toHaveBeenCalledWith('mine', {
      start: at(16, 11),
      end: at(16, 12),
    });
    expect(ghost(container)).toBeNull();
    expect(day('Friday, October 16')).toContainElement(block('mine'));
    expect(block('mine')).toHaveClass('motion-safe:animate-pulse');
    // It can't be dragged again until the server has it.
    expect(block('mine')).not.toHaveClass('cursor-grab');
    expect(block('mine').querySelector('[data-edge]')).toBeNull();

    finish();
    await waitFor(() => expect(block('mine')).not.toHaveClass('motion-safe:animate-pulse'));
    // Still where it was dropped while the booking itself catches up.
    expect(day('Friday, October 16')).toContainElement(block('mine'));

    await setBookings([booking('mine', at(16, 11), at(16, 12), { version: 2 }), theirs]);
    expect(day('Friday, October 16')).toContainElement(block('mine'));
    expect(block('mine')).toHaveClass('cursor-grab');

    // Moved back by someone else: it shows where the server says.
    await setBookings([booking('mine', at(14, 9), at(14, 10), { version: 3 }), theirs]);
    expect(day('Wednesday, October 14')).toContainElement(block('mine'));
  });

  it('keeps showing a later move when an earlier one is answered after it', async () => {
    const store = makeStore();
    const answers: { resolve: () => void; reject: (err: unknown) => void }[] = [];
    store.updateBooking.mockImplementation(
      () => new Promise<void>((resolve, reject) => answers.push({ resolve, reject })),
    );
    const { fixture, setBookings } = await setUp([mine], { store });
    /** Lets the calendar take an answer in and draw what it does. */
    const drawn = async () => {
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
    };

    // To Friday; the booking catches up before the server answers, so it can move again.
    drag(block('mine'), [2, 9, 10], [4, 11, 10]);
    fireEvent.pointerUp(block('mine'), pointer(4, 11, 10));
    await setBookings([booking('mine', at(16, 11), at(16, 12), { version: 2 })]);
    // On to Thursday, then the move to Friday is answered.
    drag(block('mine'), [4, 11, 10], [3, 11, 10]);
    fireEvent.pointerUp(block('mine'), pointer(3, 11, 10));
    answers[0]!.resolve();
    await drawn();
    expect(day('Thursday, October 15')).toContainElement(block('mine'));
    expect(block('mine')).toHaveClass('motion-safe:animate-pulse');

    // On to Saturday, then the move to Thursday is refused.
    await setBookings([booking('mine', at(15, 11), at(15, 12), { version: 3 })]);
    drag(block('mine'), [3, 11, 10], [5, 11, 10]);
    fireEvent.pointerUp(block('mine'), pointer(5, 11, 10));
    answers[1]!.reject({ code: 'functions/failed-precondition', message: 'That room is busy.' });
    await drawn();
    expect(toast.error).toHaveBeenCalledWith('That room is busy.');
    expect(day('Saturday, October 17')).toContainElement(block('mine'));
    expect(block('mine')).toHaveClass('motion-safe:animate-pulse');
    expect(store.updateBooking).toHaveBeenCalledTimes(3);
  });

  it('puts a booking back, and says why, when the server refuses the move', async () => {
    const store = makeStore();
    store.updateBooking.mockRejectedValue({
      code: 'functions/failed-precondition',
      message: 'This meeting is already over.',
    });
    await setUp([mine], { store });

    drag(block('mine'), [2, 9, 10], [4, 11, 10]);
    fireEvent.pointerUp(block('mine'), pointer(4, 11, 10));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This meeting is already over.'));
    expect(day('Wednesday, October 14')).toContainElement(block('mine'));
    expect(block('mine')).toHaveClass('cursor-grab');
  });

  it('refuses a drop on another booking or in the past', async () => {
    const { container, store } = await setUp();

    drag(block('mine'), [2, 9, 10], [2, 11, 40]);
    expect(ghost(container)).toHaveClass('text-destructive');
    fireEvent.pointerUp(block('mine'), pointer(2, 11, 40));
    expect(toast.error).toHaveBeenLastCalledWith(
      'The room is already booked for part of that time.',
    );

    drag(block('mine'), [2, 9, 10], [0, 9, 10]);
    fireEvent.pointerUp(block('mine'), pointer(0, 9, 10));
    expect(toast.error).toHaveBeenLastCalledWith('That time has already passed.');

    expect(store.updateBooking).not.toHaveBeenCalled();
    expect(day('Wednesday, October 14')).toContainElement(block('mine'));
  });

  it("doesn't send a booking dropped where it was", async () => {
    const { store, bookingOpened } = await setUp();

    drag(block('mine'), [2, 9, 10], [2, 9, 16]);
    fireEvent.pointerUp(block('mine'), pointer(2, 9, 16));
    fireEvent.click(block('mine'));

    expect(store.updateBooking).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(bookingOpened).not.toHaveBeenCalled();
  });

  it('pulls the start or the end of a booking', async () => {
    const { store, setBookings } = await setUp([
      booking('untitled', at(14, 9), at(14, 10), { title: '' }),
      started,
    ]);
    const untitled = () =>
      screen
        .getByRole('button', { name: /^Untitled meeting,/ })
        .querySelector('[data-edge="start"]')!;

    drag(untitled(), [2, 9], [2, 8, 30]);
    expect(ghost(document.body)).toHaveTextContent('Untitled meeting');
    fireEvent.pointerUp(untitled(), pointer(2, 8, 30));
    expect(store.updateBooking).toHaveBeenLastCalledWith('untitled', {
      start: at(14, 8, 30),
      end: at(14, 10),
    });

    await setBookings([started]);
    const end = block('now').querySelector('[data-edge="end"]')!;
    drag(end, [1, 10, 30], [1, 11]);
    fireEvent.pointerUp(end, pointer(1, 11));
    expect(store.updateBooking).toHaveBeenLastCalledWith('now', {
      start: at(13, 9, 30),
      end: at(13, 11),
    });
  });

  it('calls off a drag with Escape', async () => {
    const { container, store, bookingOpened } = await setUp();

    drag(block('mine'), [2, 9, 10], [4, 11, 10]);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(ghost(container)).toBeNull();
    fireEvent.pointerUp(block('mine'), pointer(4, 11, 10));
    fireEvent.click(block('mine'));
    expect(store.updateBooking).not.toHaveBeenCalled();
    expect(bookingOpened).not.toHaveBeenCalled();

    // With nothing being dragged, Escape leaves clicks alone.
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(block('mine'));
    expect(bookingOpened).toHaveBeenCalledWith(mine);
  });

  it('calls off a drag when the browser takes the pointer to scroll', async () => {
    const { container, store } = await setUp();

    drag(block('mine'), [2, 9, 10], [4, 11, 10]);
    fireEvent.pointerCancel(block('mine'), pointer(4, 11, 10));
    expect(ghost(container)).toBeNull();
    fireEvent.pointerUp(block('mine'), pointer(4, 11, 10));
    expect(store.updateBooking).not.toHaveBeenCalled();
  });

  describe('on a touch screen', () => {
    const touch = (column: number, hour: number, minute = 0) =>
      pointer(column, hour, minute, { pointerType: 'touch' });
    /** Holds a finger still for as long as a drag needs, and lets the calendar show it. */
    const holdStill = async (fixture: { whenStable(): Promise<unknown> }) => {
      await new Promise((resolve) => setTimeout(resolve, HOLD_MS + 20));
      await fixture.whenStable();
    };
    /** Whether a swipe across the calendar would scroll the page. */
    const scrolls = () => fireEvent.touchMove(day('Thursday, October 15'));
    let vibrate: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      vibrate = vi.fn();
      Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true });
    });

    afterEach(() => {
      delete (navigator as { vibrate?: unknown }).vibrate;
    });

    it('books a slot tapped', async () => {
      const { slotPicked, fixture } = await setUp([]);

      fireEvent.pointerDown(day('Thursday, October 15'), touch(3, 14, 7));
      // Nothing shows pressed: it may be a swipe.
      expect(slotGhost()).toBeNull();
      expect(scrolls()).toBe(true);
      fireEvent.pointerUp(day('Thursday, October 15'), touch(3, 14, 7));
      fireEvent.click(day('Thursday, October 15'), touch(3, 14, 7));

      expect(slotPicked).toHaveBeenCalledExactlyOnceWith({
        start: at(15, 14),
        end: at(15, 14, 30),
      });
      await holdStill(fixture);
      expect(vibrate).not.toHaveBeenCalled();
    });

    it('lets a finger that moves before it is held scroll the page', async () => {
      const { slotPicked, fixture } = await setUp([]);

      fireEvent.pointerDown(day('Thursday, October 15'), touch(3, 14));
      // 20 minutes is 16px: further than a held finger drifts.
      fireEvent.pointerMove(day('Thursday, October 15'), touch(3, 14, 20));
      await holdStill(fixture);

      expect(vibrate).not.toHaveBeenCalled();
      expect(slotGhost()).toBeNull();
      expect(scrolls()).toBe(true);
      fireEvent.pointerUp(day('Thursday, October 15'), touch(3, 15));
      fireEvent.click(day('Thursday, October 15'), touch(3, 15));
      expect(slotPicked).not.toHaveBeenCalled();
    });

    it('keeps holding a finger when another one taps and lifts', async () => {
      const { fixture } = await setUp([]);

      fireEvent.pointerDown(day('Thursday, October 15'), touch(3, 14));
      // A second finger, on a day gone by, which books nothing.
      fireEvent.pointerDown(day('Monday, October 12'), { ...touch(0, 9), pointerId: 2 });
      fireEvent.pointerUp(day('Monday, October 12'), { ...touch(0, 9), pointerId: 2 });
      await holdStill(fixture);

      expect(vibrate).toHaveBeenCalledWith(10);
      expect(slotGhost()).toBeInTheDocument();
    });

    it('drags out a slot once a finger is held, holding the page still', async () => {
      const { slotPicked, fixture } = await setUp([]);

      fireEvent.pointerDown(day('Thursday, October 15'), touch(3, 14));
      // A drift under 10px doesn't let go.
      fireEvent.pointerMove(day('Thursday, October 15'), touch(3, 14, 10));
      await holdStill(fixture);

      expect(vibrate).toHaveBeenCalledWith(10);
      expect(slotGhost()).toBeInTheDocument();
      expect(scrolls()).toBe(false);
      fireEvent.pointerMove(day('Thursday, October 15'), touch(3, 15, 30));
      expect(within(day('Thursday, October 15')).getByText('1 hr 30 min')).toBeInTheDocument();
      fireEvent.pointerUp(day('Thursday, October 15'), touch(3, 15, 30));

      // The phone sends no click after a long press: the slot is booked anyway.
      await waitFor(() =>
        expect(slotPicked).toHaveBeenCalledExactlyOnceWith({
          start: at(15, 14),
          end: at(15, 15, 30),
        }),
      );
      expect(scrolls()).toBe(true);
    });

    it('books a slot held once, when the phone does send its click', async () => {
      const { slotPicked, fixture } = await setUp([]);

      fireEvent.pointerDown(day('Thursday, October 15'), touch(3, 14));
      await holdStill(fixture);
      fireEvent.pointerUp(day('Thursday, October 15'), touch(3, 14));
      fireEvent.click(day('Thursday, October 15'), touch(3, 14));
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(slotPicked).toHaveBeenCalledExactlyOnceWith({
        start: at(15, 14),
        end: at(15, 14, 30),
      });
    });

    it('opens a booking tapped, and lifts one held to move it', async () => {
      const { store, bookingOpened, fixture } = await setUp();

      fireEvent.pointerDown(block('mine'), touch(2, 9, 10));
      fireEvent.pointerUp(block('mine'), touch(2, 9, 10));
      fireEvent.click(block('mine'));
      expect(bookingOpened).toHaveBeenCalledExactlyOnceWith(mine);

      fireEvent.pointerDown(block('mine'), touch(2, 9, 10));
      expect(block('mine')).not.toHaveClass('motion-safe:scale-[1.02]');
      await holdStill(fixture);
      expect(block('mine')).toHaveClass('motion-safe:scale-[1.02]');
      expect(scrolls()).toBe(false);

      fireEvent.pointerMove(block('mine'), touch(4, 11, 10));
      expect(ghost(document.body)).toHaveTextContent('11:00 AM – 12:00 PM');
      fireEvent.pointerUp(block('mine'), touch(4, 11, 10));
      expect(store.updateBooking).toHaveBeenCalledWith('mine', {
        start: at(16, 11),
        end: at(16, 12),
      });
      expect(bookingOpened).toHaveBeenCalledOnce();
    });

    it("picks up a slot held on a phone that can't buzz", async () => {
      delete (navigator as { vibrate?: unknown }).vibrate;
      const { fixture } = await setUp([]);

      fireEvent.pointerDown(day('Thursday, October 15'), touch(3, 14));
      await holdStill(fixture);

      expect(slotGhost()).toBeInTheDocument();
    });

    it("keeps the phone's long-press menu away only while something is held", async () => {
      const { fixture } = await setUp([]);

      expect(fireEvent.contextMenu(day('Thursday, October 15'))).toBe(true);
      fireEvent.pointerDown(day('Thursday, October 15'), touch(3, 14));
      await holdStill(fixture);
      expect(fireEvent.contextMenu(day('Thursday, October 15'))).toBe(false);
    });
  });
});
