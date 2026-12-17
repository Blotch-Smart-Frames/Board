import { signal } from '@angular/core';
import type { Booking } from '../../../shared/types/board';
import { CalendarDrag, type GridPoint } from './calendar-drag';
import type { TimeSpan } from './calendar-layout';

/** London wall-clock time on a day in October 2026: summer time until the 25th. */
const at = (day: number, hour: number, minute = 0) =>
  Date.UTC(2026, 9, day, day < 25 ? hour - 1 : hour, minute);
const ts = (millis: number) => ({ toMillis: () => millis });
const booking = (start: number, end: number) =>
  ({ id: 'b1', start: ts(start), end: ts(end) }) as unknown as Booking;

/** Pointer events 10px to the right for every column, and a pixel for every minute. */
const pointer = ({ column, minutes }: GridPoint, pointerId = 1) =>
  ({ clientX: column * 10, clientY: minutes, pointerId }) as PointerEvent;
const point = (column: number, hour: number, minute = 0): GridPoint => ({
  column,
  minutes: hour * 60 + minute,
});

/** A drag on a calendar from `firstDay`, at a `now` before every day these tests use unless given. */
function dragFrom(
  firstDay = '2026-10-12',
  {
    now = signal(Date.UTC(2026, 0, 1)),
    taken = signal<readonly TimeSpan[]>([]),
  }: {
    now?: ReturnType<typeof signal<number>>;
    taken?: ReturnType<typeof signal<readonly TimeSpan[]>>;
  } = {},
) {
  return new CalendarDrag({
    firstDay: () => firstDay,
    timeZone: () => 'Europe/London',
    now,
    taken,
  });
}

/** Presses at `from` and moves to `to`, as the calendar does. */
function drag(
  calendar: CalendarDrag,
  kind: Parameters<CalendarDrag['begin']>[0],
  from: GridPoint,
  to: GridPoint,
  target: Parameters<CalendarDrag['begin']>[3],
) {
  calendar.begin(kind, pointer(from), from, target);
  calendar.move(pointer(to), to);
}

describe('CalendarDrag', () => {
  it('does nothing until a press', () => {
    const calendar = dragFrom();
    expect(calendar.active()).toBe(false);
    expect(calendar.moved()).toBe(false);
    expect(calendar.dragging()).toBeNull();
    expect(calendar.pressed()).toBeNull();
    expect(calendar.preview()).toBeNull();
    calendar.move(pointer(point(0, 9)), point(0, 9));
    expect(calendar.end(pointer(point(0, 9)))).toBeNull();
  });

  it('picks the half hour from the quarter hour clicked', () => {
    const calendar = dragFrom();
    calendar.begin('create', pointer(point(1, 9, 7)), point(1, 9, 7), { column: 1 });
    // A wobble under 4px is still a click.
    calendar.move(
      { clientX: 13, clientY: 9 * 60 + 10, pointerId: 1 } as PointerEvent,
      point(1, 9, 10),
    );
    expect(calendar.active()).toBe(true);
    expect(calendar.moved()).toBe(false);
    expect(calendar.dragging()).toBeNull();
    expect(calendar.preview()).toBeNull();
    // What the press will book, to show it pressed.
    expect(calendar.pressed()).toEqual({ start: at(13, 9), end: at(13, 9, 30) });

    expect(calendar.end(pointer(point(1, 9, 10)))).toEqual({
      kind: 'pick',
      start: at(13, 9),
      end: at(13, 9, 30),
    });
    expect(calendar.end(pointer(point(1, 9, 10)))).toBeNull();
  });

  it('cuts a slot clicked late in the evening at midnight', () => {
    const calendar = dragFrom();
    calendar.begin('create', pointer(point(0, 23, 50)), point(0, 23, 50), { column: 0 });
    expect(calendar.end(pointer(point(0, 23, 50)))).toEqual({
      kind: 'pick',
      start: at(12, 23, 45),
      end: at(13, 0),
    });
  });

  it('picks the quarter hours dragged over, either way up the column', () => {
    const calendar = dragFrom();
    drag(calendar, 'create', point(2, 10, 10), point(2, 9, 20), { column: 2 });
    expect(calendar.moved()).toBe(true);
    expect(calendar.dragging()).toBe('create');
    expect(calendar.pressed()).toBeNull();
    expect(calendar.preview()).toEqual({
      booking: null,
      start: at(14, 9, 15),
      end: at(14, 10, 15),
    });
    expect(calendar.end(pointer(point(2, 9, 20)))).toEqual({
      kind: 'pick',
      start: at(14, 9, 15),
      end: at(14, 10, 15),
    });
  });

  it('picks at least a quarter hour, and stays in the column it began in', () => {
    const calendar = dragFrom();
    calendar.begin('create', pointer(point(2, 10)), point(2, 10), { column: 2 });
    // Sideways into the next day: the same times, in the first column.
    calendar.move({ clientX: 35, clientY: 600, pointerId: 1 } as PointerEvent, point(3, 10));
    expect(calendar.preview()).toEqual({ booking: null, start: at(14, 10), end: at(14, 10, 15) });
  });

  it('never picks an empty slot in the hour the clocks skip', () => {
    // The clocks go forward at 01:00 on Sunday 28 March 2027, straight to 02:00 summer time.
    const calendar = dragFrom('2027-03-22');
    drag(calendar, 'create', point(6, 1), point(6, 2), { column: 6 });
    // 01:00 doesn't happen, so the hour picked runs from 02:00 to 03:00 summer time.
    expect(calendar.end(pointer(point(6, 2)))).toEqual({
      kind: 'pick',
      start: Date.UTC(2027, 2, 28, 1),
      end: Date.UTC(2027, 2, 28, 2),
    });

    calendar.begin('create', pointer(point(6, 1, 30)), point(6, 1, 30), { column: 6 });
    expect(calendar.end(pointer(point(6, 1, 30)))).toEqual({
      kind: 'pick',
      start: Date.UTC(2027, 2, 28, 1, 30),
      end: Date.UTC(2027, 2, 28, 2),
    });
  });

  it('cuts a slot clicked short at the next booking, and books from now in the quarter hour under way', () => {
    const now = signal(at(13, 10, 5));
    const taken = signal<readonly TimeSpan[]>([{ start: at(13, 10, 20), end: at(13, 11) }]);
    const calendar = dragFrom('2026-10-12', { now, taken });

    expect(calendar.slotAt(point(1, 10, 2))).toEqual({ start: at(13, 10, 5), end: at(13, 10, 20) });
    // Just after a booking, the slot starts when it ends.
    taken.set([{ start: at(13, 9), end: at(13, 11, 7) }]);
    expect(calendar.slotAt(point(1, 11, 10))).toEqual({
      start: at(13, 11, 7),
      end: at(13, 11, 30),
    });
    // A booking made at a room's door ends on the second it was made, as one
    // can start then too: the booking form holds whole minutes, so the slot
    // keeps to them, or the form would book from the minute before and clash.
    taken.set([{ start: at(13, 9), end: at(13, 11, 7) + 30_000 }]);
    expect(calendar.slotAt(point(1, 11, 10))).toEqual({
      start: at(13, 11, 8),
      end: at(13, 11, 30),
    });
    taken.set([{ start: at(13, 11, 22) + 30_000, end: at(13, 12) }]);
    expect(calendar.slotAt(point(1, 11, 10))).toEqual({
      start: at(13, 11),
      end: at(13, 11, 22),
    });
    // A clock that has gone past the minute starts the slot at the next one.
    taken.set([{ start: at(13, 9), end: at(13, 11, 7) }]);
    now.set(at(13, 11, 7) + 30_000);
    expect(calendar.slotAt(point(1, 11, 10))).toEqual({
      start: at(13, 11, 8),
      end: at(13, 11, 30),
    });
  });

  it('books nothing in the past, or on a booking', () => {
    const calendar = dragFrom('2026-10-12', {
      now: signal(at(13, 10)),
      taken: signal([{ start: at(13, 14), end: at(13, 15) }]),
    });

    expect(calendar.slotAt(point(1, 9, 20))).toBeNull();
    // Nor in a quarter hour that's over, though the half hour from it runs on past now.
    expect(calendar.slotAt(point(1, 9, 50))).toBeNull();
    expect(calendar.slotAt(point(0, 15))).toBeNull();
    expect(calendar.slotAt(point(1, 14, 30))).toBeNull();
    calendar.begin('create', pointer(point(1, 14, 30)), point(1, 14, 30), { column: 1 });
    expect(calendar.pressed()).toBeNull();
    expect(calendar.end(pointer(point(1, 14, 30)))).toBeNull();
  });

  it('stops a slot dragged out at the bookings either side, and at now', () => {
    const taken = signal<readonly TimeSpan[]>([
      { start: at(13, 10, 30), end: at(13, 10, 45) },
      { start: at(13, 12, 40), end: at(13, 13) },
      // On another day, so in the way of nothing.
      { start: at(14, 11), end: at(14, 12) },
    ]);
    const calendar = dragFrom('2026-10-12', { now: signal(at(13, 10, 5)), taken });

    drag(calendar, 'create', point(1, 11, 10), point(1, 14), { column: 1 });
    expect(calendar.preview()).toEqual({ booking: null, start: at(13, 11), end: at(13, 12, 40) });
    calendar.move(pointer(point(1, 8, 30)), point(1, 8, 30));
    expect(calendar.preview()).toEqual({
      booking: null,
      start: at(13, 10, 45),
      end: at(13, 11, 15),
    });
    // With the meeting before it gone, it stops at now.
    taken.set([]);
    expect(calendar.preview()).toEqual({
      booking: null,
      start: at(13, 10, 5),
      end: at(13, 11, 15),
    });
  });

  it('keeps the slot pressed when dragged wholly into the past', () => {
    // A press at the top of the quarter hour under way books its half hour from
    // now; dragged up off it, into the past, it still does.
    const calendar = dragFrom('2026-10-12', { now: signal(at(13, 10, 10)) });
    drag(calendar, 'create', point(1, 10), point(1, 9, 20), { column: 1 });
    expect(calendar.preview()).toEqual({
      booking: null,
      start: at(13, 10, 10),
      end: at(13, 10, 30),
    });
  });

  it('picks at most the longest booking there can be', () => {
    const calendar = dragFrom();
    drag(calendar, 'create', point(0, 6), point(0, 23), { column: 0 });
    expect(calendar.preview()).toEqual({ booking: null, start: at(12, 6), end: at(12, 18) });
  });

  it('picks nothing once a booking takes the time pressed', () => {
    const taken = signal<readonly TimeSpan[]>([]);
    const calendar = dragFrom('2026-10-12', { taken });
    drag(calendar, 'create', point(0, 9), point(0, 11), { column: 0 });
    expect(calendar.preview()).not.toBeNull();

    taken.set([{ start: at(12, 8), end: at(12, 12) }]);
    expect(calendar.preview()).toBeNull();
    expect(calendar.end(pointer(point(0, 11)))).toBeNull();
  });

  it('moves a booking by the quarter hours and days dragged, keeping its length', () => {
    const calendar = dragFrom();
    const meeting = booking(at(13, 9), at(13, 10));
    drag(calendar, 'move', point(1, 9, 20), point(3, 11, 28), { booking: meeting, column: 1 });

    const moved = { booking: meeting, start: at(15, 11, 15), end: at(15, 12, 15) };
    expect(calendar.preview()).toEqual(moved);
    expect(calendar.end(pointer(point(3, 11, 28)))).toEqual({ kind: 'change', ...moved });
  });

  it('lands a booking that starts off the quarter hours on one', () => {
    const calendar = dragFrom();
    const meeting = booking(at(12, 10, 7), at(12, 11, 7));
    drag(calendar, 'move', point(0, 10, 30), point(0, 11, 30), { booking: meeting, column: 0 });
    expect(calendar.preview()).toMatchObject({ start: at(12, 11), end: at(12, 12) });
  });

  it('keeps the time a booking shows when it moves across a change of the clocks', () => {
    // The clocks go back early on Sunday 25 October.
    const calendar = dragFrom('2026-10-19');
    const meeting = booking(at(24, 10), at(24, 11));
    drag(calendar, 'move', point(5, 10), point(6, 10), { booking: meeting, column: 5 });
    expect(calendar.preview()).toMatchObject({ start: at(25, 10), end: at(25, 11) });
  });

  it("doesn't change a booking that was only clicked", () => {
    const calendar = dragFrom();
    const meeting = booking(at(13, 9), at(13, 10));
    calendar.begin('move', pointer(point(1, 9, 20)), point(1, 9, 20), {
      booking: meeting,
      column: 1,
    });
    expect(calendar.end(pointer(point(1, 9, 20)))).toBeNull();
  });

  it('pulls the start of a booking, leaving at least a quarter hour', () => {
    const calendar = dragFrom();
    const meeting = booking(at(13, 9), at(13, 10));
    drag(calendar, 'resize-start', point(1, 9), point(1, 8, 20), { booking: meeting, column: 1 });
    expect(calendar.preview()).toMatchObject({ start: at(13, 8, 15), end: at(13, 10) });

    calendar.move(pointer(point(1, 9, 55)), point(1, 9, 55));
    expect(calendar.preview()).toMatchObject({ start: at(13, 9, 45), end: at(13, 10) });
  });

  it('pulls the end of a booking, leaving at least a quarter hour', () => {
    const calendar = dragFrom();
    const meeting = booking(at(13, 9), at(13, 10));
    drag(calendar, 'resize-end', point(1, 10), point(1, 11, 8), { booking: meeting, column: 1 });
    expect(calendar.preview()).toMatchObject({ start: at(13, 9), end: at(13, 11, 15) });

    calendar.move(pointer(point(1, 9, 5)), point(1, 9, 5));
    expect(calendar.preview()).toMatchObject({ start: at(13, 9), end: at(13, 9, 15) });
  });

  it('follows only the pointer that began the drag', () => {
    const calendar = dragFrom();
    calendar.begin('create', pointer(point(0, 9)), point(0, 9), { column: 0 });
    calendar.move(pointer(point(0, 11), 2), point(0, 11));
    expect(calendar.moved()).toBe(false);
    expect(calendar.end(pointer(point(0, 11), 2))).toBeNull();
    expect(calendar.end(pointer(point(0, 9)))).toMatchObject({ kind: 'pick' });
  });

  it('can be called off', () => {
    const calendar = dragFrom();
    drag(calendar, 'create', point(0, 9), point(0, 11), { column: 0 });
    calendar.cancel();
    expect(calendar.preview()).toBeNull();
    expect(calendar.end(pointer(point(0, 11)))).toBeNull();
  });

  describe('held by a finger', () => {
    const hold = (
      calendar: CalendarDrag,
      from: GridPoint,
      target: Parameters<CalendarDrag['begin']>[3],
    ) =>
      calendar.begin('booking' in target ? 'move' : 'create', pointer(from), from, target, {
        held: true,
      });

    it('waits to be held before it drags, showing nothing', () => {
      const calendar = dragFrom();
      hold(calendar, point(1, 9), { column: 1 });
      // Under the slop, and well past the 4px a mouse drags after.
      calendar.move(pointer(point(1, 9, 8)), point(1, 9, 8));

      expect(calendar.active()).toBe(true);
      expect(calendar.waiting()).toBe(true);
      expect(calendar.moved()).toBe(false);
      expect(calendar.dragging()).toBeNull();
      expect(calendar.pressed()).toBeNull();
      expect(calendar.preview()).toBeNull();
    });

    it('lets go of a finger that moves before it is held, so the page scrolls', () => {
      const calendar = dragFrom();
      hold(calendar, point(1, 9), { column: 1 });
      calendar.move(pointer(point(1, 9, 11)), point(1, 9, 11));

      expect(calendar.active()).toBe(false);
      expect(calendar.end(pointer(point(1, 9, 11)))).toBeNull();
    });

    it('books a tap as it would a click, and leaves a tapped booking to open', () => {
      const calendar = dragFrom();
      hold(calendar, point(1, 9, 7), { column: 1 });
      expect(calendar.end(pointer(point(1, 9, 7)))).toEqual({
        kind: 'pick',
        start: at(13, 9),
        end: at(13, 9, 30),
      });

      hold(calendar, point(1, 9), { booking: booking(at(13, 9), at(13, 10)), column: 1 });
      expect(calendar.end(pointer(point(1, 9)))).toBeNull();
    });

    it('drags from where the finger is once held', () => {
      const calendar = dragFrom();
      hold(calendar, point(1, 9), { column: 1 });
      calendar.move(pointer(point(1, 9, 6)), point(1, 9, 6));

      calendar.arm();
      expect(calendar.waiting()).toBe(false);
      expect(calendar.pressed()).toEqual({ start: at(13, 9), end: at(13, 9, 30) });
      // Measured from where it was held, 3px is still a press.
      calendar.move(pointer(point(1, 9, 9)), point(1, 9, 9));
      expect(calendar.moved()).toBe(false);

      calendar.move(pointer(point(1, 11)), point(1, 11));
      expect(calendar.dragging()).toBe('create');
      expect(calendar.preview()).toEqual({ booking: null, start: at(13, 9), end: at(13, 11) });
      expect(calendar.end(pointer(point(1, 11)))).toEqual({
        kind: 'pick',
        start: at(13, 9),
        end: at(13, 11),
      });
    });

    it('drags in the day the finger is on once held, when it drifted into the next one', () => {
      const calendar = dragFrom();
      hold(calendar, point(1, 9), { column: 1 });
      // 10px to the right: still held, but over Wednesday now.
      calendar.move(pointer(point(2, 9)), point(2, 9));

      calendar.arm();
      expect(calendar.pressed()).toEqual({ start: at(14, 9), end: at(14, 9, 30) });
      calendar.move(pointer(point(2, 10)), point(2, 10));
      expect(calendar.end(pointer(point(2, 10)))).toEqual({
        kind: 'pick',
        start: at(14, 9),
        end: at(14, 10),
      });
    });

    it('lifts a held booking until it moves', () => {
      const calendar = dragFrom();
      const held = booking(at(13, 9), at(13, 10));
      hold(calendar, point(1, 9), { booking: held, column: 1 });
      expect(calendar.lifted()).toBeNull();

      calendar.arm();
      expect(calendar.lifted()).toBe(held);
      calendar.move(pointer(point(1, 10)), point(1, 10));
      expect(calendar.lifted()).toBeNull();
      expect(calendar.dragging()).toBe('move');
      expect(calendar.end(pointer(point(1, 10)))).toEqual({
        kind: 'change',
        booking: held,
        start: at(13, 10),
        end: at(13, 11),
      });
    });

    it('arms only a finger waiting, and only once', () => {
      const calendar = dragFrom();
      calendar.arm();
      expect(calendar.active()).toBe(false);

      // A mouse's press is armed from the start: arming again doesn't move where it began.
      calendar.begin('create', pointer(point(1, 9)), point(1, 9), { column: 1 });
      calendar.move(pointer(point(1, 9, 2)), point(1, 9, 2));
      calendar.arm();
      calendar.move(pointer(point(1, 9, 5)), point(1, 9, 5));
      expect(calendar.moved()).toBe(true);
    });
  });
});
