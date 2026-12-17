import { computed, signal } from '@angular/core';
import {
  MAX_BOOKING_MINUTES,
  addDays,
  dayKeyAt,
  dayKeyBounds,
  type Booking,
} from '../../../shared/types/board';
import { DAY_MINUTES, daysBetween, instantAt, minutesIntoDay } from '../data/room-time';
import { SNAP_MINUTES, freeTimeAround, type TimeSpan } from './calendar-layout';

/** Where a pointer is on the calendar: which day's column, and how many minutes into that day. */
export type GridPoint = { column: number; minutes: number };

/** What a drag does: move a booking, pull one of its edges, or pick a slot for a new one. */
export type DragKind = 'move' | 'resize-start' | 'resize-end' | 'create';

/** The parts of a pointer event a drag follows, so a scroll can move it on without one. */
export type PointerAt = Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>;

type Pointer = { x: number; y: number; point: GridPoint };

type DragState = {
  kind: DragKind;
  pointerId: number;
  down: Pointer;
  /** Where the pointer is now. */
  at: Pointer;
  /** The booking dragged, with its times when the drag began; none for a new slot. */
  booking: Booking | null;
  origin: TimeSpan;
  /** The column the grabbed piece of the booking is in, for its edges. */
  column: number;
  /**
   * Whether the press can drag yet. A finger has to be held still first, so
   * a swipe scrolls the calendar; a mouse can drag straight away.
   */
  armed: boolean;
};

export type DragPreview = { booking: Booking | null; start: number; end: number };

export type DragResult =
  | { kind: 'change'; booking: Booking; start: number; end: number }
  | { kind: 'pick'; start: number; end: number };

/** How far the pointer goes before a press becomes a drag, so a click stays a click. */
const DRAG_THRESHOLD_PX = 4;
/** How far a finger can drift while it's held before it counts as a swipe, to scroll. */
export const HOLD_SLOP_PX = 10;
const MIN_MINUTES = SNAP_MINUTES;
/** How long a slot picked with a click is, as the booking form suggests. */
export const CLICKED_SLOT_MINUTES = 30;
const MINUTE = 60_000;

/** How far the pointer has gone from where it went down, along whichever axis is further. */
const distanceMoved = ({ at, down }: Pick<DragState, 'at' | 'down'>) =>
  Math.max(Math.abs(at.x - down.x), Math.abs(at.y - down.y));

const snap = (minutes: number) => Math.round(minutes / SNAP_MINUTES) * SNAP_MINUTES;
const floorSnap = (minutes: number) => Math.floor(minutes / SNAP_MINUTES) * SNAP_MINUTES;
const ceilSnap = (minutes: number) => Math.ceil(minutes / SNAP_MINUTES) * SNAP_MINUTES;

type DragHooks = {
  /** The first day on show, as `YYYY-MM-DD`: column 0. */
  readonly firstDay: () => string;
  readonly timeZone: () => string;
  /** Epoch milliseconds now: nothing before it can be booked. */
  readonly now: () => number;
  /** The bookings on show, at the times they're shown: a new one can't overlap them. */
  readonly taken: () => readonly TimeSpan[];
};

/**
 * Pointer state and the time math for dragging on the room calendar, kept out
 * of the component as the Timeline does with its bars. Times move in quarter
 * hours of the office's wall clock, so a booking dragged across a change of
 * the clocks keeps the time it shows. The component turns pointer positions
 * into grid points, since only it can measure the page.
 */
export class CalendarDrag {
  private readonly state = signal<DragState | null>(null);

  constructor(private readonly hooks: DragHooks) {}

  /** Whether a press is down, dragging or not. */
  readonly active = computed(() => this.state() !== null);

  /** A finger is down, but hasn't been held long enough to drag. */
  readonly waiting = computed(() => {
    const state = this.state();
    return !!state && !state.armed;
  });

  /** Whether the pointer has gone far enough to be dragging rather than clicking. */
  readonly moved = computed(() => {
    const state = this.state();
    return !!state && state.armed && distanceMoved(state) >= DRAG_THRESHOLD_PX;
  });

  /** A booking held, ready to be dragged, that hasn't moved yet. */
  readonly lifted = computed<Booking | null>(() => {
    const state = this.state();
    return state?.armed && !this.moved() ? state.booking : null;
  });

  /** What's being dragged, once the press has become a drag. */
  readonly dragging = computed<DragKind | null>(() => (this.moved() ? this.state()!.kind : null));

  /** The slot a press on an empty part of the calendar will book, until it becomes a drag. */
  readonly pressed = computed<TimeSpan | null>(() => {
    const state = this.state();
    return state?.kind === 'create' && state.armed && !this.moved()
      ? this.slotAt(state.down.point)
      : null;
  });

  /** The times a drag would give, while it's going. */
  readonly preview = computed<DragPreview | null>(() => {
    const state = this.state();
    if (!state || !this.moved()) return null;
    const span = this.spanFor(state, state.at.point);
    return span && { booking: state.booking, ...span };
  });

  /**
   * Starts a press. A `held` one, by a finger, waits for {@link arm} before
   * it drags, and lets go once it drifts, so the calendar can scroll.
   */
  begin(
    kind: DragKind,
    event: PointerAt,
    point: GridPoint,
    target: { booking: Booking; column: number } | { column: number },
    { held = false }: { held?: boolean } = {},
  ): void {
    const booking = 'booking' in target ? target.booking : null;
    const down = { x: event.clientX, y: event.clientY, point };
    this.state.set({
      kind,
      pointerId: event.pointerId,
      down,
      at: down,
      booking,
      origin: booking
        ? { start: booking.start.toMillis(), end: booking.end.toMillis() }
        : { start: 0, end: 0 },
      column: target.column,
      armed: !held,
    });
  }

  /**
   * The finger has been held long enough: the press can drag now, from where
   * it is. A new booking is made in the day it's on, which a finger can drift
   * into while it's held; a booking's own day stays where it is.
   */
  arm(): void {
    const state = this.state();
    if (!state || state.armed) return;
    const column = state.kind === 'create' ? state.at.point.column : state.column;
    this.state.set({ ...state, armed: true, down: state.at, column });
  }

  move(event: PointerAt, point: GridPoint): void {
    const state = this.state();
    if (state?.pointerId !== event.pointerId) return;
    const next = { ...state, at: { x: event.clientX, y: event.clientY, point } };
    // A finger that moves before it's held is scrolling: let it.
    if (!state.armed && distanceMoved(next) > HOLD_SLOP_PX) {
      this.cancel();
      return;
    }
    this.state.set(next);
  }

  /** Ends the drag and says what it did: a new time for a booking, or a slot picked. */
  end(event: PointerAt): DragResult | null {
    const state = this.state();
    if (!state || state.pointerId !== event.pointerId) return null;
    const preview = this.preview();
    this.cancel();
    // A tap: a slot is booked as for a click, and a booking opens on its click.
    if (!state.armed) {
      if (state.booking) return null;
      const span = this.slotAt(state.down.point);
      return span && { kind: 'pick', start: span.start, end: span.end };
    }
    if (!state.booking) {
      const span = preview ?? this.slotAt(state.down.point);
      return span && { kind: 'pick', start: span.start, end: span.end };
    }
    return preview
      ? { kind: 'change', booking: state.booking, start: preview.start, end: preview.end }
      : null;
  }

  cancel(): void {
    this.state.set(null);
  }

  /**
   * What a click at `point` books: the half hour from the quarter hour
   * clicked, cut short by the next booking or midnight, and from now when it's
   * under way. Null where nothing can be booked: in the past, or on a booking.
   */
  slotAt(point: GridPoint): TimeSpan | null {
    const start = floorSnap(point.minutes);
    const slot = this.slot(
      point.column,
      start,
      Math.min(start + CLICKED_SLOT_MINUTES, DAY_MINUTES),
    );
    // A quarter hour that's over books nothing, though the half hour from it runs on past now.
    if (slot.start + SNAP_MINUTES * MINUTE <= this.nextMinute()) return null;
    return this.fit(slot, this.freeAt(point));
  }

  private spanFor(state: DragState, point: GridPoint): TimeSpan | null {
    const at = (column: number, minutes: number) =>
      instantAt(this.hooks.firstDay(), column * DAY_MINUTES + minutes, this.hooks.timeZone());
    const { origin } = state;
    switch (state.kind) {
      case 'create': {
        // Up or down the column it began in, whichever way the pointer goes,
        // stopping at the bookings either side and at now.
        const from = Math.min(state.down.point.minutes, point.minutes);
        const to = Math.max(state.down.point.minutes, point.minutes);
        const start = floorSnap(from);
        const span = this.slot(state.column, start, Math.max(ceilSnap(to), start + MIN_MINUTES));
        // Dragged wholly into the past, it keeps the slot pressed.
        const fitted =
          this.fit(span, this.freeAt(state.down.point)) ?? this.slotAt(state.down.point);
        return (
          fitted && {
            start: fitted.start,
            end: Math.min(fitted.end, fitted.start + MAX_BOOKING_MINUTES * MINUTE),
          }
        );
      }
      case 'move': {
        // The start lands on a quarter hour, even for a booking made at 10:07.
        const moved = this.gridMinutes(point) - this.gridMinutes(state.down.point);
        const start = instantAt(
          this.hooks.firstDay(),
          snap(this.gridMinutesAt(origin.start) + moved),
          this.hooks.timeZone(),
        );
        return { start, end: start + (origin.end - origin.start) };
      }
      case 'resize-start':
        return {
          start: Math.min(at(state.column, snap(point.minutes)), origin.end - MIN_MINUTES * MINUTE),
          end: origin.end,
        };
      case 'resize-end':
        return {
          start: origin.start,
          end: Math.max(at(state.column, snap(point.minutes)), origin.start + MIN_MINUTES * MINUTE),
        };
    }
  }

  /**
   * The free time around `point` on its day, from now at the earliest. A
   * point in the past stands for now, so a click on the quarter hour under way
   * books the rest of it.
   */
  private freeAt(point: GridPoint): TimeSpan | null {
    const zone = this.hooks.timeZone();
    const first = this.hooks.firstDay();
    const now = this.nextMinute();
    const pointed = instantAt(first, point.column * DAY_MINUTES + Math.floor(point.minutes), zone);
    const day = dayKeyBounds(addDays(first, point.column), zone);
    return freeTimeAround(Math.max(pointed, now), this.hooks.taken(), {
      start: Math.max(day.start, now),
      end: day.end,
    });
  }

  /** Now, or the next whole minute once the clock has gone past one: the earliest a booking can start. */
  private nextMinute(): number {
    return Math.ceil(this.hooks.now() / MINUTE) * MINUTE;
  }

  /**
   * The whole minutes of `span` inside `free`, or null when there are none.
   * The booking form holds times to the minute, and a booking made at a
   * room's door starts and ends on the second it was made: a slot starting
   * when one of those ends would be booked from the minute before, and clash.
   */
  private fit(span: TimeSpan, free: TimeSpan | null): TimeSpan | null {
    if (!free) return null;
    const start = Math.ceil(Math.max(span.start, free.start) / MINUTE) * MINUTE;
    const end = Math.floor(Math.min(span.end, free.end) / MINUTE) * MINUTE;
    return end > start ? { start, end } : null;
  }

  /**
   * The instants from `from` to `to` minutes into a column's day. On the night
   * the clocks go forward, the hour they skip names the same instants as the
   * hour after it, so a slot that would come out empty or backwards keeps the
   * length picked from its start instead.
   */
  private slot(column: number, from: number, to: number): TimeSpan {
    const first = this.hooks.firstDay();
    const zone = this.hooks.timeZone();
    const start = instantAt(first, column * DAY_MINUTES + from, zone);
    const end = instantAt(first, column * DAY_MINUTES + to, zone);
    return { start, end: end > start ? end : start + (to - from) * MINUTE };
  }

  private gridMinutes({ column, minutes }: GridPoint): number {
    return column * DAY_MINUTES + minutes;
  }

  /** Minutes from the first day's midnight to `instant`, on the office's wall clock. */
  private gridMinutesAt(instant: number): number {
    const zone = this.hooks.timeZone();
    const day = dayKeyAt(zone, instant);
    return (
      daysBetween(this.hooks.firstDay(), day) * DAY_MINUTES + minutesIntoDay(day, instant, zone)
    );
  }
}
