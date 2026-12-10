import { describe, expect, it } from 'vitest';
import {
  addDays,
  dayKeyAt,
  dayKeyBounds,
  parseDayKey,
  zonedDayBounds,
  zonedParts,
  zonedTimeToUtc,
} from './zoned-time';

const LONDON = 'Europe/London';
const hours = (n: number) => n * 3_600_000;

describe('zonedParts', () => {
  it('reads wall-clock time in a zone, midnight as hour 0', () => {
    expect(zonedParts('Asia/Tokyo', Date.UTC(2026, 0, 1, 15, 4, 5))).toEqual({
      year: 2026,
      month: 1,
      day: 2,
      hour: 0,
      minute: 4,
      second: 5,
    });
  });
});

describe('zonedTimeToUtc', () => {
  it('converts winter and summer wall-clock times', () => {
    expect(zonedTimeToUtc({ year: 2026, month: 1, day: 15, hour: 9, minute: 30 }, LONDON)).toBe(
      Date.UTC(2026, 0, 15, 9, 30),
    );
    expect(zonedTimeToUtc({ year: 2026, month: 7, day: 15, hour: 9, minute: 30 }, LONDON)).toBe(
      Date.UTC(2026, 6, 15, 8, 30),
    );
    expect(
      zonedTimeToUtc({ year: 2026, month: 7, day: 15, hour: 9, minute: 0 }, 'America/New_York'),
    ).toBe(Date.UTC(2026, 6, 15, 13, 0));
  });

  it('moves a time skipped by the clocks going forward on by an hour', () => {
    // London skips 01:00–02:00 on 29 March 2026.
    expect(zonedTimeToUtc({ year: 2026, month: 3, day: 29, hour: 1, minute: 30 }, LONDON)).toBe(
      Date.UTC(2026, 2, 29, 1, 30),
    );
  });

  it('picks the later of a time that happens twice when the clocks go back', () => {
    // London runs 01:00–02:00 twice on 25 October 2026.
    expect(zonedTimeToUtc({ year: 2026, month: 10, day: 25, hour: 1, minute: 30 }, LONDON)).toBe(
      Date.UTC(2026, 9, 25, 1, 30),
    );
  });

  it('gets clock-change days right in a zone behind UTC too', () => {
    const newYork = (month: number, day: number, hour: number, minute = 0) =>
      zonedTimeToUtc({ year: 2026, month, day, hour, minute }, 'America/New_York');

    // New York skips 02:00–03:00 on 8 March 2026: before it is UTC−5, after it UTC−4.
    expect(newYork(3, 8, 1, 30)).toBe(Date.UTC(2026, 2, 8, 6, 30));
    expect(newYork(3, 8, 2, 30)).toBe(Date.UTC(2026, 2, 8, 7, 30));
    expect(newYork(3, 8, 3, 30)).toBe(Date.UTC(2026, 2, 8, 7, 30));
    expect(newYork(3, 8, 5)).toBe(Date.UTC(2026, 2, 8, 9, 0));
    // It runs 01:00–02:00 twice on 1 November 2026, first at UTC−4, then at UTC−5.
    expect(newYork(11, 1, 0, 30)).toBe(Date.UTC(2026, 10, 1, 4, 30));
    expect(newYork(11, 1, 1, 30)).toBe(Date.UTC(2026, 10, 1, 6, 30));
    expect(newYork(11, 1, 2, 30)).toBe(Date.UTC(2026, 10, 1, 7, 30));
  });

  it('finds the latest instant showing each time on a clock-change day, or moves a skipped one on an hour', () => {
    const days: [string, number, number][] = [
      ['America/New_York', 3, 8],
      ['America/New_York', 11, 1],
      [LONDON, 3, 29],
      [LONDON, 10, 25],
      ['Australia/Sydney', 4, 5],
      ['Australia/Sydney', 10, 4],
    ];
    const key = ({ hour, minute }: { hour: number; minute: number }) => hour * 60 + minute;
    for (const [timeZone, month, day] of days) {
      // Every instant that shows this date on the zone's clocks, latest last, by wall-clock time.
      const latest = new Map<number, number>();
      for (
        let at = Date.UTC(2026, month - 1, day) - hours(24);
        at < Date.UTC(2026, month - 1, day) + hours(48);
        at += 900_000
      ) {
        const parts = zonedParts(timeZone, at);
        if (parts.month === month && parts.day === day) latest.set(key(parts), at);
      }
      for (let minutes = 0; minutes < 24 * 60; minutes += 15) {
        const time = {
          year: 2026,
          month,
          day,
          hour: Math.floor(minutes / 60),
          minute: minutes % 60,
        };
        const at = zonedTimeToUtc(time, timeZone);
        const expected = latest.get(minutes) ?? latest.get(minutes + 60);
        expect({ timeZone, minutes, at }).toEqual({ timeZone, minutes, at: expected });
      }
    }
  });
});

describe('day keys', () => {
  it('names the local date at an instant', () => {
    expect(dayKeyAt(LONDON, Date.UTC(2026, 6, 15, 23, 30))).toBe('2026-07-16');
    expect(dayKeyAt('America/Los_Angeles', Date.UTC(2026, 6, 15, 3, 0))).toBe('2026-07-14');
  });

  it('parses valid keys and rejects others', () => {
    expect(parseDayKey('2026-02-28')).toEqual({ year: 2026, month: 2, day: 28 });
    expect(parseDayKey('2026-02-30')).toBeNull();
    expect(parseDayKey('2026-2-3')).toBeNull();
    expect(parseDayKey('today')).toBeNull();
  });

  it('adds and subtracts days across months and years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(() => addDays('nope', 1)).toThrow('Not a YYYY-MM-DD date: nope');
  });
});

describe('day bounds', () => {
  it('spans a normal day in the zone', () => {
    expect(dayKeyBounds('2026-07-15', LONDON)).toEqual({
      start: Date.UTC(2026, 6, 14, 23),
      end: Date.UTC(2026, 6, 15, 23),
    });
  });

  it('is 23 hours long when the clocks go forward and 25 when they go back', () => {
    const spring = dayKeyBounds('2026-03-29', LONDON);
    expect(spring.end - spring.start).toBe(hours(23));
    const autumn = dayKeyBounds('2026-10-25', LONDON);
    expect(autumn.end - autumn.start).toBe(hours(25));
  });

  it('finds the day around an instant', () => {
    expect(zonedDayBounds('Asia/Tokyo', Date.UTC(2026, 0, 1, 15))).toEqual({
      start: Date.UTC(2026, 0, 1, 15),
      end: Date.UTC(2026, 0, 2, 15),
    });
  });

  it('rejects a bad key', () => {
    expect(() => dayKeyBounds('2026-13-01', LONDON)).toThrow('Not a YYYY-MM-DD date');
  });
});
