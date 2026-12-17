import type { Booking, BookingStatus } from '../../../shared/types/board';
import { freeTimeAround, layoutSpans, spanProblem, type CalendarSpan } from './calendar-layout';

const ZONE = 'Europe/London';
/** Monday 12 to Sunday 18 October 2026, on summer time (UTC+1). */
const DAYS = [
  '2026-10-12',
  '2026-10-13',
  '2026-10-14',
  '2026-10-15',
  '2026-10-16',
  '2026-10-17',
  '2026-10-18',
];
/** London wall-clock time on a day in October 2026. */
const at = (day: number, hour: number, minute = 0) => Date.UTC(2026, 9, day, hour - 1, minute);
const ts = (millis: number) => ({ toMillis: () => millis });

function booking(
  id: string,
  start: number,
  end: number,
  status: BookingStatus = 'confirmed',
): Booking {
  return { id, start: ts(start), end: ts(end), status } as unknown as Booking;
}

const span = (id: string, start: number, end: number): CalendarSpan => ({
  booking: booking(id, start, end),
  start,
  end,
});

const placed = (spans: CalendarSpan[]) =>
  layoutSpans(spans, DAYS, ZONE).map(({ booking, column, top, bottom, lane, lanes }) => ({
    id: booking.id,
    column,
    top,
    bottom,
    lane,
    lanes,
  }));

describe('layoutSpans', () => {
  it('puts a booking in its day, in minutes into that day', () => {
    const [segment] = layoutSpans([span('a', at(13, 9, 30), at(13, 10, 45))], DAYS, ZONE);
    expect(segment).toMatchObject({
      column: 1,
      top: 570,
      bottom: 645,
      startsHere: true,
      endsHere: true,
      lane: 0,
      lanes: 1,
    });
  });

  it('cuts a booking that runs past midnight into a piece for each day', () => {
    const segments = layoutSpans([span('late', at(12, 22), at(13, 2))], DAYS, ZONE);
    expect(segments).toMatchObject([
      { column: 0, top: 1320, bottom: 1440, startsHere: true, endsHere: false },
      { column: 1, top: 0, bottom: 120, startsHere: false, endsHere: true },
    ]);
  });

  it('keeps a booking in the hour the clocks go back over the right way up', () => {
    // 01:45 summer time to 01:15 winter time on Sunday 25 October: half an hour.
    const [segment] = layoutSpans(
      [span('late', Date.UTC(2026, 9, 25, 0, 45), Date.UTC(2026, 9, 25, 1, 15))],
      ['2026-10-25'],
      ZONE,
    );
    expect(segment).toMatchObject({ top: 105, bottom: 135, lane: 0, lanes: 1 });
  });

  it('leaves out bookings on other days', () => {
    expect(layoutSpans([span('next', at(19, 9), at(19, 10))], DAYS, ZONE)).toEqual([]);
  });

  it('puts overlapping bookings side by side, sharing lanes within each run of overlaps', () => {
    expect(
      placed([
        span('a', at(14, 9), at(14, 11)),
        span('b', at(14, 10), at(14, 12)),
        span('c', at(14, 11), at(14, 12, 30)),
        span('short', at(14, 13), at(14, 13, 30)),
        span('long', at(14, 13), at(14, 15)),
      ]),
    ).toEqual([
      { id: 'a', column: 2, top: 540, bottom: 660, lane: 0, lanes: 2 },
      { id: 'b', column: 2, top: 600, bottom: 720, lane: 1, lanes: 2 },
      // Starts as 'a' ends, so it takes its lane.
      { id: 'c', column: 2, top: 660, bottom: 750, lane: 0, lanes: 2 },
      // The longer of two that start together goes first.
      { id: 'long', column: 2, top: 780, bottom: 900, lane: 0, lanes: 2 },
      { id: 'short', column: 2, top: 780, bottom: 810, lane: 1, lanes: 2 },
    ]);
  });
});

describe('freeTimeAround', () => {
  const day = { start: at(13, 0), end: at(14, 0) };
  const taken = [
    { start: at(13, 9), end: at(13, 10) },
    { start: at(13, 12), end: at(13, 13) },
    { start: at(13, 15), end: at(13, 16) },
  ];

  it('runs from the end of the meeting before to the start of the one after', () => {
    expect(freeTimeAround(at(13, 11), taken, day)).toEqual({ start: at(13, 10), end: at(13, 12) });
    // Back to back: a meeting's end is free, its start isn't.
    expect(freeTimeAround(at(13, 10), taken, day)).toEqual({ start: at(13, 10), end: at(13, 12) });
    expect(freeTimeAround(at(13, 12), taken, day)).toBeNull();
  });

  it('runs to the ends of the time it has, with nothing booked there', () => {
    expect(freeTimeAround(at(13, 8), taken, day)).toEqual({ start: at(13, 0), end: at(13, 9) });
    expect(freeTimeAround(at(13, 20), taken, day)).toEqual({ start: at(13, 16), end: at(14, 0) });
    expect(freeTimeAround(at(13, 20), [], day)).toEqual(day);
  });

  it('has nothing for a time outside it', () => {
    expect(freeTimeAround(at(12, 23), taken, day)).toBeNull();
    expect(freeTimeAround(at(14, 0), taken, day)).toBeNull();
  });
});

describe('spanProblem', () => {
  const NOW = at(13, 10);
  const upcoming = booking('mine', at(13, 11), at(13, 12));

  it('allows a free time to come', () => {
    expect(
      spanProblem({ start: at(14, 9), end: at(14, 10) }, upcoming, [upcoming], NOW),
    ).toBeNull();
  });

  it('refuses a booking over 12 hours', () => {
    expect(spanProblem({ start: at(14, 8), end: at(14, 20, 15) }, upcoming, [], NOW)).toBe(
      'A booking can be at most 12 hours long.',
    );
  });

  it('refuses a start in the past, but lets a meeting on now keep its start', () => {
    expect(spanProblem({ start: at(13, 9, 45), end: at(13, 11) }, upcoming, [], NOW)).toBe(
      'That time has already passed.',
    );
    const started = booking('now', at(13, 9), at(13, 10, 30));
    expect(spanProblem({ start: at(13, 9), end: at(13, 11) }, started, [], NOW)).toBeNull();
    expect(spanProblem({ start: at(13, 9), end: at(13, 10) }, started, [], NOW)).toBe(
      'That time has already passed.',
    );
  });

  it('refuses a time another booking has, back to back aside', () => {
    const others = [
      upcoming,
      booking('other', at(13, 14), at(13, 15)),
      booking('gone', at(13, 12), at(13, 13), 'cancelled'),
    ];
    const clash = 'The room is already booked for part of that time.';
    expect(spanProblem({ start: at(13, 13, 30), end: at(13, 14, 30) }, upcoming, others, NOW)).toBe(
      clash,
    );
    expect(spanProblem({ start: at(13, 14, 30), end: at(13, 16) }, upcoming, others, NOW)).toBe(
      clash,
    );
    expect(spanProblem({ start: at(13, 12), end: at(13, 14) }, upcoming, others, NOW)).toBeNull();
    expect(spanProblem({ start: at(13, 15), end: at(13, 16) }, upcoming, others, NOW)).toBeNull();
  });
});
