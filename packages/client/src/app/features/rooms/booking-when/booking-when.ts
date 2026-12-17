import {
  Component,
  ElementRef,
  LOCALE_ID,
  computed,
  effect,
  inject,
  input,
  model,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { HlmCalendar } from '@spartan-ng/helm/calendar';
import { MAX_BOOKING_MINUTES, addDays, dayKeyAt } from '../../../shared/types/board';
import { parseDateInput, toDateInputValue } from '../../../shared/utils/date-input';
import {
  endTimeOptions,
  parseClock,
  startTimeOptions,
  type TimeOption,
} from '../data/booking-times';
import { instantAt, minutesIntoDay, timeFormatter } from '../data/room-time';

type Edge = 'start' | 'end';
type Panel = `${Edge}-date` | `${Edge}-time`;

const MINUTE = 60_000;
/** How far ahead a room can be booked, as the server allows. */
const MAX_ADVANCE_DAYS = 366;

/**
 * When a meeting is, as Google Calendar asks it: a row for the start and one
 * for the end, each a date and a time. Choosing either opens what picks it
 * under its row, a month or a list of times, and only one is open at once.
 * The end's times say how long the meeting would be, and run past midnight
 * into the next day. A time can be typed too. Moving the start keeps the
 * meeting's length. Times are on the office's wall clock in `timeZone`.
 */
@Component({
  selector: 'app-booking-when',
  imports: [HlmCalendar],
  host: {
    class: 'flex flex-col',
    '(focusout)': 'onFocusOut($event)',
    '(document:pointerdown)': 'onPointerDownAnywhere($event)',
  },
  template: `
    @for (edge of edges; track edge) {
      <div class="flex items-center gap-1">
        <button
          type="button"
          class="hover:bg-accent focus-visible:ring-ring/50 flex h-10 min-w-0 flex-1 items-center rounded-md px-2 text-left text-sm outline-none focus-visible:ring-3 disabled:pointer-events-none disabled:opacity-50"
          [class.bg-accent]="isOpen(edge, 'date')"
          [class.text-primary]="isOpen(edge, 'date')"
          [id]="idPrefix() + edge + '-date'"
          [disabled]="edge === 'start' && startLocked()"
          [attr.aria-expanded]="isOpen(edge, 'date')"
          [attr.aria-controls]="idPrefix() + edge + '-date-panel'"
          [attr.aria-label]="(edge === 'start' ? 'Start date: ' : 'End date: ') + dateLabel(edge)"
          (click)="toggle(edge, 'date')"
        >
          <span class="truncate">{{ dateLabel(edge) }}</span>
        </button>
        <label class="sr-only" [for]="idPrefix() + edge + '-time'">{{
          edge === 'start' ? 'Start time' : 'End time'
        }}</label>
        <input
          type="text"
          role="combobox"
          autocomplete="off"
          aria-autocomplete="list"
          class="hover:bg-accent focus-visible:ring-ring/50 placeholder:text-muted-foreground h-10 w-28 shrink-0 cursor-pointer rounded-md bg-transparent px-2 text-right text-sm outline-none focus:cursor-text focus-visible:ring-3 disabled:pointer-events-none disabled:opacity-50"
          [class.bg-accent]="isOpen(edge, 'time')"
          [class.text-primary]="isOpen(edge, 'time')"
          [id]="idPrefix() + edge + '-time'"
          [value]="timeText(edge)"
          [readOnly]="coarsePointer"
          [attr.inputmode]="coarsePointer ? 'none' : null"
          [disabled]="edge === 'start' && startLocked()"
          [attr.aria-expanded]="isOpen(edge, 'time')"
          [attr.aria-controls]="idPrefix() + edge + '-time-list'"
          [attr.aria-activedescendant]="activeId(edge)"
          (click)="clickTime(edge)"
          (input)="type(edge, $any($event.target).value)"
          (keydown)="onTimeKeydown(edge, $event)"
          (blur)="commitTyped(edge)"
        />
      </div>

      @if (isOpen(edge, 'date')) {
        <div class="expand" animate.enter="expand-enter" animate.leave="expand-leave">
          <div>
            <div class="flex justify-center pt-1 pb-3" [id]="idPrefix() + edge + '-date-panel'">
              <hlm-calendar
                class="bg-transparent [--cell-size:--spacing(10)]"
                [date]="pickedDay(edge)"
                [min]="dayRange(edge).min"
                [max]="dayRange(edge).max"
                (dateChange)="pickDay(edge, $event)"
              />
            </div>
          </div>
        </div>
      }
      @if (isOpen(edge, 'time')) {
        <div class="expand" animate.enter="expand-enter" animate.leave="expand-leave">
          <div>
            <ul
              #timeList
              role="listbox"
              class="no-scrollbar scroll-fade relative my-1 max-h-56 overflow-y-auto overscroll-contain rounded-md border p-1"
              [id]="idPrefix() + edge + '-time-list'"
              [attr.aria-label]="edge === 'start' ? 'Start times' : 'End times'"
            >
              @for (option of options(); track option.instant; let i = $index) {
                <li
                  role="option"
                  class="flex cursor-pointer items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-sm select-none aria-disabled:pointer-events-none aria-disabled:opacity-50"
                  [class.bg-accent]="i === active()"
                  [class.text-primary]="option.instant === value(edge)"
                  [class.font-medium]="option.instant === value(edge)"
                  [id]="idPrefix() + edge + '-time-' + i"
                  [attr.aria-selected]="option.instant === value(edge)"
                  [attr.aria-disabled]="isPast(edge, option) || null"
                  [attr.data-selected]="option.instant === value(edge) || null"
                  (mousedown)="$event.preventDefault()"
                  (click)="isPast(edge, option) || pickTime(edge, option.instant)"
                >
                  <span>{{ option.label }}</span>
                  @if (option.duration) {
                    <span class="text-muted-foreground text-xs">{{ option.duration }}</span>
                  }
                </li>
              }
            </ul>
          </div>
        </div>
      }
    }
  `,
})
export class BookingWhen {
  private readonly locale = inject(LOCALE_ID);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** The start, in epoch milliseconds. */
  readonly start = model.required<number>();
  /** The end, in epoch milliseconds. */
  readonly end = model.required<number>();
  readonly timeZone = input.required<string>();
  /** Epoch milliseconds now: times before it are greyed out for the start. */
  readonly now = input.required<number>();
  /** The meeting has started, so its start can't change. */
  readonly startLocked = input(false);
  /** Prefixes the ids of the rows' controls, for labels elsewhere to point at. */
  readonly idPrefix = input('booking-');

  protected readonly edges: readonly Edge[] = ['start', 'end'];
  /** What's open under a row, if anything. */
  protected readonly open = signal<Panel | null>(null);
  /** A time being typed, before it's taken. */
  private readonly typed = signal<{ edge: Edge; text: string } | null>(null);
  /** The time the arrow keys are on in the open list, by its place in it. */
  protected readonly active = signal(-1);
  /** Phones and tablets pick from the list: a keyboard would cover it. */
  protected readonly coarsePointer =
    typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

  private readonly timeList = viewChild<ElementRef<HTMLElement>>('timeList');

  private readonly format = computed(() => timeFormatter(this.locale, this.timeZone()));
  private readonly dayFormat = computed(
    () =>
      new Intl.DateTimeFormat(this.locale, {
        timeZone: this.timeZone(),
        weekday: 'long',
        day: 'numeric',
        month: 'short',
      }),
  );
  private readonly dayFormatWithYear = computed(
    () =>
      new Intl.DateTimeFormat(this.locale, {
        timeZone: this.timeZone(),
        weekday: 'long',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }),
  );

  /** The times in the open list: the start's, or else the end's. Only read while one is open. */
  protected readonly options = computed<TimeOption[]>(() => {
    const zone = this.timeZone();
    return this.open() === 'start-time'
      ? startTimeOptions(dayKeyAt(zone, this.start()), zone, this.start(), this.format())
      : endTimeOptions(this.start(), zone, this.end(), this.format());
  });

  // A list opens on the time it has, in the middle of what shows. An end
  // that isn't after the start isn't listed, and the list opens at its top.
  private readonly scrollToChosen = effect(() => {
    const list = this.timeList()?.nativeElement;
    if (!list) return;
    untracked(() => {
      const chosen = list.querySelector<HTMLElement>('[data-selected]');
      if (chosen) {
        list.scrollTop = chosen.offsetTop - list.clientHeight / 2 + chosen.offsetHeight / 2;
      }
    });
  });

  protected value(edge: Edge): number {
    return edge === 'start' ? this.start() : this.end();
  }

  protected dateLabel(edge: Edge): string {
    const instant = this.value(edge);
    const zone = this.timeZone();
    const sameYear = dayKeyAt(zone, instant).slice(0, 4) === dayKeyAt(zone, this.now()).slice(0, 4);
    return (sameYear ? this.dayFormat() : this.dayFormatWithYear()).format(instant);
  }

  protected timeText(edge: Edge): string {
    const typed = this.typed();
    return typed?.edge === edge ? typed.text : this.format()(this.value(edge));
  }

  protected activeId(edge: Edge): string | null {
    const index = this.active();
    return this.open() === `${edge}-time` && index >= 0
      ? `${this.idPrefix()}${edge}-time-${index}`
      : null;
  }

  /** The day a row's month shows picked, as the calendar holds days. */
  protected pickedDay(edge: Edge): Date {
    return parseDateInput(dayKeyAt(this.timeZone(), this.value(edge)))!;
  }

  /** The start can be any day from today to a year on; the end, its own day or the next. */
  protected dayRange(edge: Edge): { min: Date; max: Date } {
    const zone = this.timeZone();
    const from = edge === 'start' ? dayKeyAt(zone, this.now()) : dayKeyAt(zone, this.start());
    const to =
      edge === 'start'
        ? addDays(from, MAX_ADVANCE_DAYS)
        : dayKeyAt(zone, this.start() + MAX_BOOKING_MINUTES * MINUTE);
    return { min: parseDateInput(from)!, max: parseDateInput(to)! };
  }

  /** A start time that's already gone by, which the server would refuse. */
  protected isPast(edge: Edge, option: TimeOption): boolean {
    return this.isGone(edge, option.instant);
  }

  /** Whether `instant` is a new start that's gone by: one the booking has already is kept. */
  private isGone(edge: Edge, instant: number): boolean {
    return (
      edge === 'start' &&
      instant !== this.start() &&
      instant < Math.floor(this.now() / MINUTE) * MINUTE
    );
  }

  protected isOpen(edge: Edge, part: 'date' | 'time'): boolean {
    return this.open() === `${edge}-${part}`;
  }

  protected toggle(edge: Edge, part: 'date' | 'time'): void {
    const panel: Panel = `${edge}-${part}`;
    this.typed.set(null);
    this.active.set(-1);
    this.open.update((open) => (open === panel ? null : panel));
  }

  /** A click opens or closes the list, but leaves it open while a time is being typed. */
  protected clickTime(edge: Edge): void {
    if (this.typed()?.edge === edge) return;
    this.toggle(edge, 'time');
  }

  /**
   * Moves a row to another day, at the same time of day. The calendar gives
   * null for the day it has picked, picked again: that keeps the day.
   */
  protected pickDay(edge: Edge, date: Date | null): void {
    if (date) {
      const zone = this.timeZone();
      const instant = this.value(edge);
      const minutes = minutesIntoDay(dayKeyAt(zone, instant), instant, zone);
      this.set(edge, instantAt(toDateInputValue(date), minutes, zone));
    }
    this.open.set(null);
    this.refocus(edge, 'date');
  }

  protected pickTime(edge: Edge, instant: number): void {
    this.typed.set(null);
    this.set(edge, instant);
    this.open.set(null);
    this.active.set(-1);
  }

  /**
   * Typing opens the list. A time typed in full is on the time it will be, as
   * Enter or Tab takes it ("12" is noon); one still being typed is on the
   * first time that reads like it so far.
   */
  protected type(edge: Edge, text: string): void {
    this.typed.set({ edge, text });
    this.open.set(`${edge}-time`);
    const options = this.options();
    const minutes = parseClock(text);
    if (minutes !== null) {
      const instant = this.typedInstant(edge, minutes);
      this.active.set(options.findIndex((option) => option.instant === instant));
      return;
    }
    const typed = text.trim().toLowerCase().replace(/\s+/g, '');
    this.active.set(
      typed
        ? options.findIndex((option) =>
            option.label.toLowerCase().replace(/\s+/g, '').startsWith(typed),
          )
        : -1,
    );
  }

  protected onTimeKeydown(edge: Edge, event: KeyboardEvent): void {
    const open = this.open() === `${edge}-time`;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        if (!open) {
          this.toggle(edge, 'time');
          this.active.set(
            this.options().findIndex((option) => option.instant === this.value(edge)),
          );
          return;
        }
        this.step(edge, event.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      case 'Enter': {
        // Not the form's: Enter here takes the time.
        event.preventDefault();
        const option = open ? this.options()[this.active()] : undefined;
        if (option && !this.isPast(edge, option)) this.pickTime(edge, option.instant);
        else this.commitTyped(edge);
        this.open.set(null);
        return;
      }
      case 'Escape':
        if (open || this.typed()) {
          // Closes the list, not the dialog.
          event.preventDefault();
          event.stopPropagation();
          this.typed.set(null);
          this.open.set(null);
        }
        return;
    }
  }

  /** Takes a time typed by hand, if it is one and not a start gone by. */
  protected commitTyped(edge: Edge): void {
    const typed = this.typed();
    if (typed?.edge !== edge) return;
    this.typed.set(null);
    const minutes = parseClock(typed.text);
    if (minutes === null) return;
    const instant = this.typedInstant(edge, minutes);
    if (this.isGone(edge, instant)) return;
    this.set(edge, instant);
  }

  /**
   * When a time typed by hand is: on the start's day, and for an end before
   * the start, the next day's, as long as the meeting would still fit. The
   * time a row shows already stays as it is: on the night the clocks go
   * back, the hour they repeat reads the same twice.
   */
  private typedInstant(edge: Edge, minutes: number): number {
    const zone = this.timeZone();
    const current = this.value(edge);
    if (minutes === minutesIntoDay(dayKeyAt(zone, current), current, zone)) return current;
    const day = dayKeyAt(zone, this.start());
    const instant = instantAt(day, minutes, zone);
    if (edge === 'end' && instant <= this.start()) {
      const next = instantAt(addDays(day, 1), minutes, zone);
      if (next - this.start() <= MAX_BOOKING_MINUTES * MINUTE) return next;
    }
    return instant;
  }

  /** Anything open closes once focus leaves the rows. */
  protected onFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget as Node | null;
    if (next && this.host.nativeElement.contains(next)) return;
    this.open.set(null);
  }

  /**
   * A press anywhere else closes what's open too: Safari doesn't focus a
   * button that's tapped, so focus can't be relied on to leave.
   */
  protected onPointerDownAnywhere(event: PointerEvent): void {
    if (this.open() === null) return;
    if (event.target instanceof Node && this.host.nativeElement.contains(event.target)) return;
    this.open.set(null);
  }

  /** A new start keeps the meeting's length; a new end is just the end. */
  private set(edge: Edge, instant: number): void {
    if (edge === 'end') {
      this.end.set(instant);
      return;
    }
    const length = this.end() - this.start();
    this.start.set(instant);
    this.end.set(instant + length);
  }

  private step(edge: Edge, by: 1 | -1): void {
    const options = this.options();
    let index = this.active();
    if (index < 0) index = options.findIndex((option) => option.instant === this.value(edge));
    for (let tries = 0; tries < options.length; tries++) {
      index = (index + by + options.length) % options.length;
      if (!this.isPast(edge, options[index]!)) break;
    }
    this.active.set(index);
    const option =
      this.timeList()?.nativeElement.querySelectorAll<HTMLElement>('[role="option"]')[index];
    option?.scrollIntoView?.({ block: 'nearest' });
  }

  /** Back to the row's button once its month closes, so focus isn't lost with it. */
  private refocus(edge: Edge, part: 'date'): void {
    const id = `${this.idPrefix()}${edge}-${part}`;
    queueMicrotask(() =>
      [...this.host.nativeElement.querySelectorAll<HTMLElement>('button')]
        .find((button) => button.id === id)
        ?.focus(),
    );
  }
}
