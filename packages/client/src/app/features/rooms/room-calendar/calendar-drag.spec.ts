import type { Booking } from '../../../shared/types/board';
import { CalendarDrag, type GridPoint } from './calendar-drag';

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

function dragFrom(firstDay = '2026-10-12') {
  return new CalendarDrag({ firstDay: () => firstDay, timeZone: () => 'Europe/London' });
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
    expect(calendar.moved()).toBe(false);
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
    expect(calendar.moved()).toBe(false);
    expect(calendar.preview()).toBeNull();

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
});
