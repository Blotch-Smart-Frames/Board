import { computed, signal } from '@angular/core';
import { dayKeyAt, type Booking } from '../../../shared/types/board';
import { DAY_MINUTES, daysBetween, instantAt, minutesIntoDay } from '../data/room-time';
import { SNAP_MINUTES } from './calendar-layout';

/** Where a pointer is on the calendar: which day's column, and how many minutes into that day. */
export type GridPoint = { column: number; minutes: number };

/** What a drag does: move a booking, pull one of its edges, or pick a slot for a new one. */
export type DragKind = 'move' | 'resize-start' | 'resize-end' | 'create';

type Pointer = { x: number; y: number; point: GridPoint };

type DragState = {
  kind: DragKind;
  pointerId: number;
  down: Pointer;
  /** Where the pointer is now. */
  at: Pointer;
  /** The booking dragged, with its times when the drag began; none for a new slot. */
  booking: Booking | null;
  origin: { start: number; end: number };
  /** The column the grabbed piece of the booking is in, for its edges. */
  column: number;
};

export type DragPreview = { booking: Booking | null; start: number; end: number };

export type DragResult =
  | { kind: 'change'; booking: Booking; start: number; end: number }
  | { kind: 'pick'; start: number; end: number };

/** How far the pointer goes before a press becomes a drag, so a click stays a click. */
const DRAG_THRESHOLD_PX = 4;
const MIN_MINUTES = SNAP_MINUTES;
/** How long a slot picked with a click is, as the booking form suggests. */
export const CLICKED_SLOT_MINUTES = 30;
const MINUTE = 60_000;

const snap = (minutes: number) => Math.round(minutes / SNAP_MINUTES) * SNAP_MINUTES;
const floorSnap = (minutes: number) => Math.floor(minutes / SNAP_MINUTES) * SNAP_MINUTES;
const ceilSnap = (minutes: number) => Math.ceil(minutes / SNAP_MINUTES) * SNAP_MINUTES;

type DragHooks = {
  /** The first day on show, as `YYYY-MM-DD`: column 0. */
  readonly firstDay: () => string;
  readonly timeZone: () => string;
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

  /** Whether the pointer has gone far enough to be dragging rather than clicking. */
  readonly moved = computed(() => {
    const state = this.state();
    return (
      !!state &&
      (Math.abs(state.at.x - state.down.x) >= DRAG_THRESHOLD_PX ||
        Math.abs(state.at.y - state.down.y) >= DRAG_THRESHOLD_PX)
    );
  });

  /** The times a drag would give, while it's going. */
  readonly preview = computed<DragPreview | null>(() => {
    const state = this.state();
    if (!state || !this.moved()) return null;
    return { booking: state.booking, ...this.spanFor(state, state.at.point) };
  });

  begin(
    kind: DragKind,
    event: PointerEvent,
    point: GridPoint,
    target: { booking: Booking; column: number } | { column: number },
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
    });
  }

  move(event: PointerEvent, point: GridPoint): void {
    const state = this.state();
    if (state?.pointerId !== event.pointerId) return;
    this.state.set({ ...state, at: { x: event.clientX, y: event.clientY, point } });
  }

  /** Ends the drag and says what it did: a new time for a booking, or a slot picked. */
  end(event: PointerEvent): DragResult | null {
    const state = this.state();
    if (!state || state.pointerId !== event.pointerId) return null;
    const preview = this.preview();
    this.cancel();
    if (!state.booking) {
      const span = preview ?? this.clickedSlot(state.column, state.down.point.minutes);
      return { kind: 'pick', start: span.start, end: span.end };
    }
    return preview
      ? { kind: 'change', booking: state.booking, start: preview.start, end: preview.end }
      : null;
  }

  cancel(): void {
    this.state.set(null);
  }

  private spanFor(state: DragState, point: GridPoint): { start: number; end: number } {
    const at = (column: number, minutes: number) =>
      instantAt(this.hooks.firstDay(), column * DAY_MINUTES + minutes, this.hooks.timeZone());
    const { origin } = state;
    switch (state.kind) {
      case 'create': {
        // Up or down the column it began in, whichever way the pointer goes.
        const from = Math.min(state.down.point.minutes, point.minutes);
        const to = Math.max(state.down.point.minutes, point.minutes);
        const start = floorSnap(from);
        return this.slot(state.column, start, Math.max(ceilSnap(to), start + MIN_MINUTES));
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

  /** The half hour from the quarter hour clicked, cut short at midnight. */
  private clickedSlot(column: number, minutes: number): { start: number; end: number } {
    const start = floorSnap(minutes);
    return this.slot(column, start, Math.min(start + CLICKED_SLOT_MINUTES, DAY_MINUTES));
  }

  /**
   * The instants from `from` to `to` minutes into a column's day. On the night
   * the clocks go forward, the hour they skip names the same instants as the
   * hour after it, so a slot that would come out empty or backwards keeps the
   * length picked from its start instead.
   */
  private slot(column: number, from: number, to: number): { start: number; end: number } {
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
