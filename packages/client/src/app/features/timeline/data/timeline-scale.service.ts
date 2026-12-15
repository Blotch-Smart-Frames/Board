import { Injectable, computed, signal } from '@angular/core';
import { addDays, endOfDay, startOfDay } from 'date-fns';

export const MS_PER_DAY = 86_400_000;

/** How many days before today the timeline opens at. */
const OPENING_PAST_DAYS = 3;
/**
 * How many days the range starts before the opening day. They sit just out of
 * view when the timeline opens, so it can be scrolled back from there, and
 * scrolling into them adds more.
 */
const LEAD_IN_DAYS = 7;
const DEFAULT_RANGE_FUTURE_DAYS = 14;
const DEFAULT_EXPANSION_DAYS = 7;
const DEFAULT_DAY_WIDTH_PX = 120;

export type TimeRange = { start: number; end: number };

function defaultRange(today: Date): TimeRange {
  return {
    start: addDays(today, -(OPENING_PAST_DAYS + LEAD_IN_DAYS)).getTime(),
    end: endOfDay(addDays(today, DEFAULT_RANGE_FUTURE_DAYS)).getTime(),
  };
}

/**
 * Component-scoped (provided per TimelineView, not root) pixel<->time scale for
 * the Gantt view. Uses a fixed px-per-day rather than stretching the range to
 * fit the container's width, since the timeline area is meant to be wider than
 * its scroll viewport (that's what makes near-edge-scroll expansion possible).
 */
@Injectable()
export class TimelineScaleService {
  private readonly today = startOfDay(new Date());

  /** The day at the timeline's left edge when it opens, a few days before today. */
  readonly openingDay = signal(addDays(this.today, -OPENING_PAST_DAYS).getTime());

  readonly range = signal<TimeRange>(defaultRange(this.today));
  readonly dayWidthPx = signal(DEFAULT_DAY_WIDTH_PX);

  readonly totalWidthPx = computed(() => {
    const { start, end } = this.range();
    return this.valueToPixels(end - start);
  });

  /** How far into the range the opening day sits: where the timeline opens scrolled to. */
  readonly openingOffsetPx = computed(() =>
    this.valueToPixels(this.openingDay() - this.range().start),
  );

  valueToPixels(ms: number): number {
    return (ms / MS_PER_DAY) * this.dayWidthPx();
  }

  pixelsToValue(px: number): number {
    return (px / this.dayWidthPx()) * MS_PER_DAY;
  }

  expandPast(days = DEFAULT_EXPANSION_DAYS): void {
    this.range.update((r) => ({ ...r, start: addDays(new Date(r.start), -days).getTime() }));
  }

  expandFuture(days = DEFAULT_EXPANSION_DAYS): void {
    this.range.update((r) => ({ ...r, end: endOfDay(addDays(new Date(r.end), days)).getTime() }));
  }
}
