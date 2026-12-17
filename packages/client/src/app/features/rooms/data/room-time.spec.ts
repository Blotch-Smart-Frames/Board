import type { Booking, BookingStatus } from '../../../shared/types/board';
import {
  DAY_MINUTES,
  dayHeading,
  dayKeysFrom,
  daysBetween,
  describeRoomState,
  draftSpan,
  formatDay,
  formatDayRange,
  formatDuration,
  hourLabels,
  instantAt,
  minutesIntoDay,
  roomStatuses,
  slotDraft,
  weekStartKey,
  suggestedSlot,
  timeFormatter,
  toSlots,
  type BookingSlot,
} from './room-time';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 9, 13, 9, 0);
const time = timeFormatter('en-US', 'Europe/London');

const ts = (millis: number) => ({ toMillis: () => millis });

function booking(
  roomId: string,
  start: number,
  end: number,
  fields: { status?: BookingStatus; checkInDeadline?: number; checkedInAt?: number } = {},
): Booking {
  return {
    id: `${roomId}-${start}`,
    roomId,
    status: fields.status ?? 'confirmed',
    start: ts(start),
    end: ts(end),
    checkInDeadline: fields.checkInDeadline === undefined ? null : ts(fields.checkInDeadline),
    checkedInAt: fields.checkedInAt === undefined ? null : ts(fields.checkedInAt),
  } as unknown as Booking;
}

describe('timeFormatter', () => {
  it('formats in the office time zone with a plain space', () => {
    expect(time(NOW)).toBe('10:00 AM');
    expect(timeFormatter('en-GB', 'America/New_York')(NOW)).toMatch(/^0?5:00$/);
  });
});

describe('weeks and days', () => {
  it('starts weeks on Monday', () => {
    expect(weekStartKey('2026-10-13')).toBe('2026-10-12');
    expect(weekStartKey('2026-10-12')).toBe('2026-10-12');
    expect(weekStartKey('2026-10-18')).toBe('2026-10-12');
    expect(weekStartKey('2026-11-01')).toBe('2026-10-26');
  });

  it('lists days and counts the days between two', () => {
    expect(dayKeysFrom('2026-10-30', 3)).toEqual(['2026-10-30', '2026-10-31', '2026-11-01']);
    expect(daysBetween('2026-10-12', '2026-10-18')).toBe(6);
    expect(daysBetween('2026-10-18', '2026-10-12')).toBe(-6);
    // The clocks go back in London on 25 October; days still count whole.
    expect(daysBetween('2026-10-24', '2026-10-26')).toBe(2);
  });

  it('names a column and a range of days', () => {
    expect(dayHeading('en-US', 'Europe/London', '2026-10-13')).toEqual({
      weekday: 'Tue',
      date: '13',
    });
    expect(formatDayRange('en-US', 'Europe/London', '2026-10-12', '2026-10-18')).toBe(
      'Oct 12 – 18, 2026',
    );
    expect(formatDayRange('en-US', 'Europe/London', '2026-10-13', '2026-10-13')).toBe(
      'Oct 13, 2026',
    );
  });

  it("names the hours in the locale's way", () => {
    expect(hourLabels('en-US').slice(8, 14)).toEqual([
      '8 AM',
      '9 AM',
      '10 AM',
      '11 AM',
      '12 PM',
      '1 PM',
    ]);
    expect(hourLabels('en-GB')[9]).toBe('09');
  });
});

describe('minutesIntoDay and instantAt', () => {
  const zone = 'Europe/London';

  it('turn wall-clock minutes into instants and back, in the office time zone', () => {
    // 10:00 in London (BST) is 09:00 UTC.
    expect(minutesIntoDay('2026-10-13', NOW, zone)).toBe(600);
    expect(instantAt('2026-10-13', 600, zone)).toBe(NOW);
  });

  it('hold minutes to the day for instants on other days', () => {
    expect(minutesIntoDay('2026-10-13', NOW - 24 * HOUR, zone)).toBe(0);
    expect(minutesIntoDay('2026-10-13', NOW + 24 * HOUR, zone)).toBe(DAY_MINUTES);
  });

  it('run on into the next and previous days', () => {
    expect(instantAt('2026-10-12', DAY_MINUTES + 600, zone)).toBe(NOW);
    expect(instantAt('2026-10-14', -DAY_MINUTES + 600, zone)).toBe(NOW);
  });

  it('follow the wall clock across a change of the clocks', () => {
    // On 25 October the clocks go back an hour, so noon is 12:00 UTC, not 11:00.
    expect(instantAt('2026-10-25', 12 * 60, zone)).toBe(Date.UTC(2026, 9, 25, 12, 0));
    expect(minutesIntoDay('2026-10-25', Date.UTC(2026, 9, 25, 12, 0), zone)).toBe(12 * 60);
  });
});

describe('slotDraft', () => {
  it("gives a booking's day and wall-clock times", () => {
    expect(slotDraft(NOW, NOW + 90 * 60_000, 'Europe/London')).toEqual({
      date: '2026-10-13',
      start: '10:00',
      end: '11:30',
    });
  });

  it('gives a booking that runs past midnight the time it ends the next day', () => {
    expect(slotDraft(NOW + 13 * HOUR, NOW + 15 * HOUR, 'Europe/London')).toEqual({
      date: '2026-10-13',
      start: '23:00',
      end: '01:00',
    });
    expect(slotDraft(NOW + 13.75 * HOUR, NOW + 14 * HOUR, 'Europe/London')).toEqual({
      date: '2026-10-13',
      start: '23:45',
      end: '00:00',
    });
  });
});

describe('draftSpan', () => {
  it("gives a draft's times as instants in the office's time zone", () => {
    expect(
      draftSpan({ date: '2026-10-13', start: '10:00', end: '11:30' }, 'Europe/London'),
    ).toEqual({ start: NOW, end: NOW + 1.5 * HOUR });
  });

  it('ends a draft whose end is not after its start the next day', () => {
    expect(
      draftSpan({ date: '2026-10-13', start: '23:00', end: '01:00' }, 'Europe/London'),
    ).toEqual({ start: NOW + 13 * HOUR, end: NOW + 15 * HOUR });
    expect(
      draftSpan({ date: '2026-10-13', start: '23:45', end: '00:00' }, 'Europe/London'),
    ).toEqual({ start: NOW + 13.75 * HOUR, end: NOW + 14 * HOUR });
  });
});

describe('formatDay', () => {
  it('names the day in the office time zone', () => {
    expect(formatDay('en-US', 'Asia/Tokyo', '2026-10-13')).toBe('Tuesday, October 13');
  });
});

describe('formatDuration', () => {
  it('says how long a meeting lasts in hours and minutes', () => {
    expect(formatDuration(NOW, NOW + HOUR / 4)).toBe('15 min');
    expect(formatDuration(NOW, NOW + HOUR)).toBe('1 hr');
    expect(formatDuration(NOW, NOW + 1.5 * HOUR)).toBe('1 hr 30 min');
    expect(formatDuration(NOW, NOW + 12 * HOUR)).toBe('12 hr');
  });
});

describe('toSlots', () => {
  it('keeps confirmed bookings with their times in milliseconds', () => {
    const held = booking('r1', NOW, NOW + HOUR, { checkInDeadline: NOW + 1, checkedInAt: NOW });
    const slots = toSlots([held, booking('r1', NOW, NOW + HOUR, { status: 'cancelled' })]);
    expect(slots).toEqual<BookingSlot[]>([
      { start: NOW, end: NOW + HOUR, checkInDeadline: NOW + 1, checkedIn: true, booking: held },
    ]);
  });
});

describe('describeRoomState', () => {
  it('words each state', () => {
    expect(
      describeRoomState({ status: 'free', until: null, current: null, next: null }, time),
    ).toEqual({ tone: 'free', label: 'Free for the rest of today' });
    const slot = toSlots([booking('r1', NOW, NOW + HOUR)])[0]!;
    expect(
      describeRoomState({ status: 'free', until: NOW, current: null, next: slot }, time),
    ).toEqual({ tone: 'free', label: 'Free until 10:00 AM' });
    expect(
      describeRoomState({ status: 'busy', until: NOW, current: slot, next: null }, time),
    ).toEqual({ tone: 'busy', label: 'Busy until 10:00 AM' });
    expect(
      describeRoomState({ status: 'check-in', until: NOW, current: slot, next: null }, time),
    ).toEqual({ tone: 'check-in', label: 'Check in by 10:00 AM' });
  });
});

describe('roomStatuses', () => {
  it("works out each room's status from its own bookings", () => {
    const statuses = roomStatuses(
      ['r1', 'r2', 'r3'],
      [
        booking('r1', NOW - HOUR, NOW + HOUR),
        booking('r2', NOW + 2 * HOUR, NOW + 3 * HOUR),
        booking('r3', NOW - HOUR, NOW + HOUR, { status: 'released' }),
      ],
      NOW,
      time,
    );
    expect(Object.fromEntries(statuses)).toEqual({
      r1: { tone: 'busy', label: 'Busy until 11:00 AM' },
      r2: { tone: 'free', label: 'Free until 12:00 PM' },
      r3: { tone: 'free', label: 'Free for the rest of today' },
    });
  });
});

describe('suggestedSlot', () => {
  it('starts at the next quarter hour today, in the office time zone', () => {
    // 10:07 in London.
    expect(suggestedSlot('2026-10-13', '2026-10-13', NOW + 7 * 60_000, 'Europe/London')).toEqual({
      date: '2026-10-13',
      start: '10:15',
      end: '10:45',
    });
    expect(suggestedSlot('2026-10-13', '2026-10-13', NOW, 'Europe/London').start).toBe('10:00');
  });

  it('keeps the last half hour of the day', () => {
    const late = Date.UTC(2026, 9, 13, 22, 15); // 23:15 in London
    expect(suggestedSlot('2026-10-13', '2026-10-13', late, 'Europe/London')).toEqual({
      date: '2026-10-13',
      start: '23:15',
      end: '23:45',
    });
  });

  it('moves to the next morning once a half hour no longer fits today', () => {
    // 23:50 in London: 23:15 would already be in the past, and the server refuses that.
    const late = Date.UTC(2026, 9, 13, 22, 50);
    expect(suggestedSlot('2026-10-13', '2026-10-13', late, 'Europe/London')).toEqual({
      date: '2026-10-14',
      start: '09:00',
      end: '09:30',
    });
  });

  it('suggests 9:00 AM on other days', () => {
    expect(suggestedSlot('2026-10-14', '2026-10-13', NOW, 'Europe/London')).toEqual({
      date: '2026-10-14',
      start: '09:00',
      end: '09:30',
    });
  });

  describe('when the room is booked', () => {
    // 10:07 in London, so the next quarter hour is 10:15.
    const at = NOW + 7 * 60_000;
    const london = (hour: number, minute = 0) => Date.UTC(2026, 9, 13, hour - 1, minute);
    const suggest = (bookings: Booking[]) =>
      suggestedSlot('2026-10-13', '2026-10-13', at, 'Europe/London', bookings);

    it('starts once the meetings it would clash with are over', () => {
      expect(
        suggest([booking('r1', london(10), london(11)), booking('r1', london(11), london(11, 20))]),
      ).toEqual({ date: '2026-10-13', start: '11:30', end: '12:00' });
    });

    it('ignores cancelled and released bookings', () => {
      expect(
        suggest([
          booking('r1', london(10), london(11), { status: 'cancelled' }),
          booking('r1', london(10), london(11), { status: 'released' }),
        ]).start,
      ).toBe('10:15');
    });

    it('fits a half hour that ends as the next meeting starts', () => {
      expect(
        suggest([
          booking('r1', london(10), london(10, 10)),
          booking('r1', london(10, 45), london(11)),
        ]).start,
      ).toBe('10:15');
    });

    it('skips a gap shorter than half an hour', () => {
      expect(
        suggest([
          booking('r1', london(10), london(10, 30)),
          booking('r1', london(10, 45), london(11, 15)),
        ]).start,
      ).toBe('11:15');
    });

    it('keeps the next quarter hour when the rest of the day is taken', () => {
      // Booked until 23:50, after the last half hour that fits the day.
      expect(suggest([booking('r1', london(10), london(23, 50))]).start).toBe('10:15');
      // Booked into tomorrow.
      expect(suggest([booking('r1', london(10), london(25))]).start).toBe('10:15');
    });

    it('moves 9:00 AM on other days past a morning meeting', () => {
      const tomorrow = (hour: number) => Date.UTC(2026, 9, 14, hour - 1);
      expect(
        suggestedSlot('2026-10-14', '2026-10-13', NOW, 'Europe/London', [
          booking('r1', tomorrow(9), tomorrow(10)),
        ]),
      ).toEqual({ date: '2026-10-14', start: '10:00', end: '10:30' });
    });
  });
});
