import { endTimeOptions, parseClock, startTimeOptions } from './booking-times';
import { timeFormatter } from './room-time';

const ZONE = 'Europe/London';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** 10:00 in London on 13 October (summer time). */
const TEN = Date.UTC(2026, 9, 13, 9, 0);
const format = timeFormatter('en-US', ZONE);
const labels = (options: { label: string }[]) => options.map(({ label }) => label);

describe('startTimeOptions', () => {
  it("lists the day's quarter hours, from midnight", () => {
    const options = startTimeOptions('2026-10-13', ZONE, TEN, format);

    expect(options).toHaveLength(96);
    expect(options[0]).toEqual({ instant: TEN - 10 * HOUR, label: '12:00 AM', duration: null });
    expect(labels(options).slice(40, 43)).toEqual(['10:00 AM', '10:15 AM', '10:30 AM']);
    expect(options.at(-1)?.label).toBe('11:45 PM');
  });

  it("puts a start off the quarter hours in its place, but only on its own day's list", () => {
    const walkUp = TEN + 7 * MINUTE + 20_000;

    const options = startTimeOptions('2026-10-13', ZONE, walkUp, format);
    expect(options).toHaveLength(97);
    expect(options.slice(40, 43).map(({ instant }) => instant)).toEqual([
      TEN,
      walkUp,
      TEN + 15 * MINUTE,
    ]);

    expect(startTimeOptions('2026-10-14', ZONE, walkUp, format)).toHaveLength(96);
  });

  it('lists the hour the clocks skip once, as the hour after it', () => {
    // At 1:00 AM on 29 March, London's clocks go forward to 2:00 AM.
    const options = startTimeOptions('2026-03-29', ZONE, TEN, format);

    expect(options).toHaveLength(92);
    expect(labels(options).slice(3, 6)).toEqual(['12:45 AM', '2:00 AM', '2:15 AM']);
  });
});

describe('endTimeOptions', () => {
  it('lists the quarter hours after the start, for up to 12 hours, with how long each would be', () => {
    const options = endTimeOptions(TEN, ZONE, TEN + 30 * MINUTE, format);

    expect(options).toHaveLength(48);
    expect(options[0]).toEqual({
      instant: TEN + 15 * MINUTE,
      label: '10:15 AM',
      duration: '15 min',
    });
    expect(options[3]).toEqual({ instant: TEN + HOUR, label: '11:00 AM', duration: '1 hr' });
    expect(options[4]?.duration).toBe('1 hr 15 min');
    expect(options.at(-1)).toEqual({
      instant: TEN + 12 * HOUR,
      label: '10:00 PM',
      duration: '12 hr',
    });
  });

  it('runs past midnight into the next day', () => {
    const nine = TEN + 11 * HOUR;
    const options = endTimeOptions(nine, ZONE, nine + 30 * MINUTE, format);

    expect(labels(options).slice(10, 13)).toEqual(['11:45 PM', '12:00 AM', '12:15 AM']);
    expect(options.at(-1)).toMatchObject({ label: '9:00 AM', duration: '12 hr' });
  });

  it('keeps to the quarter hours from a start off them, and puts an end off them in its place', () => {
    const walkUp = TEN + 7 * MINUTE + 20_000;
    const end = walkUp + 30 * MINUTE;
    const options = endTimeOptions(walkUp, ZONE, end, format);

    expect(options[0]).toMatchObject({ label: '10:15 AM', duration: '8 min' });
    expect(options[2]).toMatchObject({ instant: end, label: '10:37 AM', duration: '30 min' });
    expect(options.at(-1)).toMatchObject({ label: '10:00 PM', duration: '11 hr 53 min' });
  });

  it("leaves out an end that isn't a possible one", () => {
    expect(endTimeOptions(TEN, ZONE, TEN - HOUR, format)).toHaveLength(48);
    expect(endTimeOptions(TEN, ZONE, TEN + 13 * HOUR, format)).toHaveLength(48);
  });

  it('counts the length in real time across the night the clocks go back', () => {
    // 1:00 AM summer time on 25 October; the clocks go back an hour at 2:00 AM.
    const start = Date.UTC(2026, 9, 25, 0, 0);
    const options = endTimeOptions(start, ZONE, start + HOUR, format);

    expect(options.find(({ label }) => label === '3:00 AM')?.duration).toBe('3 hr');
  });
});

describe('parseClock', () => {
  it.each([
    ['9', 9 * 60],
    ['0', 0],
    ['930', 9 * 60 + 30],
    ['0930', 9 * 60 + 30],
    ['9:30', 9 * 60 + 30],
    ['9.30', 9 * 60 + 30],
    ['21:30', 21 * 60 + 30],
    ['9pm', 21 * 60],
    ['9 PM', 21 * 60],
    ['9:30 a.m.', 9 * 60 + 30],
    ['9:30p', 21 * 60 + 30],
    ['12am', 0],
    ['12:15 pm', 12 * 60 + 15],
    ['  10:15  ', 10 * 60 + 15],
  ])('reads %j', (text, minutes) => {
    expect(parseClock(text)).toBe(minutes);
  });

  it.each(['', 'soon', '24', '9:60', '13pm', '0am', '9:3', '10:15:00', '-1'])(
    'finds no time in %j',
    (text) => {
      expect(parseClock(text)).toBeNull();
    },
  );
});
