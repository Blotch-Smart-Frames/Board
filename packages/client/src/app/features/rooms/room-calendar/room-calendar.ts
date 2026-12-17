import {
  Component,
  DOCUMENT,
  DestroyRef,
  ElementRef,
  LOCALE_ID,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucidePlus } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { bookingErrorMessage } from '../../../core/services/rooms-booking.service';
import { dayKeyBounds, type Booking } from '../../../shared/types/board';
import { bookingAccess } from '../data/booking-access';
import { OfficeStore } from '../data/office.store';
import {
  DAY_MINUTES,
  dayHeading,
  formatDay,
  formatDuration,
  hourLabels,
  minutesIntoDay,
} from '../data/room-time';
import { CalendarDrag, type DragKind, type GridPoint, type PointerAt } from './calendar-drag';
import {
  HOUR_PX,
  PX_PER_MINUTE,
  layoutSpans,
  spanProblem,
  type CalendarSegment,
  type CalendarSpan,
  type TimeSpan,
} from './calendar-layout';

/** A time picked on the calendar for a new booking, in epoch milliseconds. */
export type PickedSlot = TimeSpan;

/**
 * Whether a press has to be held before it drags: a finger's or a pen's,
 * which would otherwise scroll the page. A mouse drags straight away.
 */
const needsHold = (event: Pick<PointerEvent, 'pointerType'>) =>
  event.pointerType === 'touch' || event.pointerType === 'pen';

/**
 * A change sent to the server, shown in place of the booking's stored times
 * until a newer version of the booking arrives, so it doesn't jump back while
 * the server answers.
 */
type Pending = {
  /** The booking's `updatedAt` when it was dragged. */
  version: number;
  target: { start: number; end: number };
  /** The server has answered; the booking itself may not have caught up yet. */
  settled: boolean;
};

/** Where a dragged booking would go, drawn over the calendar while the pointer is down. */
type Ghost = {
  key: string;
  title: string;
  time: string;
  /** How long it would last, when a drag is changing that. */
  duration: string | null;
  tone: string;
  top: number;
  height: number;
};

type Block = {
  key: string;
  segment: CalendarSegment;
  title: string;
  time: string;
  label: string;
  tone: string;
  top: number;
  height: number;
  left: string;
  width: string;
  compact: boolean;
  canMove: boolean;
  canResizeStart: boolean;
  canResizeEnd: boolean;
  /** It's being dragged, so what's drawn here is where it was. */
  dragged: boolean;
};

/** Meetings shorter than this show their title and time on one line. */
const COMPACT_MINUTES = 45;
/** Where the calendar opens on a day that isn't today: the start of the working day. */
const MORNING_MINUTES = 8 * 60;
const MINUTE = 60_000;
/** How near the top or bottom of the calendar a drag scrolls it, in pixels. */
const EDGE_PX = 40;
/** The most a drag at an edge scrolls the calendar each frame, in pixels. */
const MAX_SCROLL_PX = 8;
/**
 * How long a finger is held still on the calendar before it drags. Until
 * then a swipe scrolls the page, as it would anywhere else.
 */
export const HOLD_MS = 450;
/**
 * How long to wait, after a held finger lifts, for a click that may not
 * come: phones don't send one after a long press.
 */
const CLICK_WAIT_MS = 120;

const TONES = {
  own: 'bg-primary text-primary-foreground hover:bg-primary/90',
  other: 'border-primary bg-primary/15 text-foreground border-l-[3px] hover:bg-primary/20',
  google: 'border-border bg-muted text-foreground border hover:bg-muted/80',
  ended: 'bg-muted text-muted-foreground',
  /** Where a dragged booking was, while it's dragged. */
  origin: 'border-primary/70 text-muted-foreground border-2 border-dashed bg-transparent',
  dragging: 'bg-primary text-primary-foreground ring-ring shadow-lg ring-2',
  invalid: 'bg-destructive/15 text-destructive ring-destructive shadow-lg ring-2',
} as const;

/**
 * A room's bookings on a time grid, a week or a day at a time, like Google
 * Calendar. A mouse over an empty slot shows what a click there books; click
 * or drag on one to book it. Drag a booking to move it, or its top or bottom
 * edge to change when it starts or ends; click one to open it. A drag near the
 * top or bottom scrolls the calendar. Times are on the office's wall clock.
 *
 * On a touch screen a swipe scrolls, and a tap books or opens as a click
 * does: a finger drags only once it's been held still for a moment, which
 * a buzz confirms where the phone can.
 */
@Component({
  selector: 'app-room-calendar',
  imports: [HlmSpinner, NgIcon],
  providers: [provideIcons({ lucidePlus })],
  host: { class: 'relative block', '(document:keydown.escape)': 'cancelDrag()' },
  template: `
    <div
      #scroller
      class="bg-card relative max-h-[calc(100dvh-16rem)] min-h-96 overflow-y-auto rounded-lg border focus-visible:outline-2"
      role="region"
      tabindex="0"
      [attr.aria-label]="label()"
      (scroll)="onScroll()"
    >
      <div
        #header
        class="bg-card sticky top-0 z-30 grid border-b"
        [style.grid-template-columns]="columnsTemplate()"
      >
        <div></div>
        @for (day of headings(); track day.key) {
          <div
            class="flex flex-col items-center gap-0.5 border-l py-2"
            [attr.aria-current]="day.today ? 'date' : null"
          >
            <span
              class="text-xs font-medium uppercase"
              [class]="day.today ? 'text-primary' : 'text-muted-foreground'"
              >{{ day.weekday }}</span
            >
            <span
              class="flex size-8 items-center justify-center rounded-full text-lg"
              [class]="day.today ? 'bg-primary text-primary-foreground font-semibold' : ''"
              >{{ day.date }}</span
            >
          </div>
        }
      </div>

      <div
        #surface
        class="relative grid select-none [-webkit-touch-callout:none]"
        [class]="dragCursor()"
        [style.grid-template-columns]="columnsTemplate()"
        [style.height.px]="dayHeight"
        (pointermove)="onPointerMove($event)"
        (pointerup)="onPointerUp($event)"
        (pointercancel)="cancelDrag()"
        (pointerleave)="onPointerLeave()"
        (click)="onGridClick()"
        (contextmenu)="onContextMenu($event)"
      >
        <div class="relative" aria-hidden="true">
          @for (label of hourLabels; track $index) {
            @if ($index > 0) {
              <span
                class="text-muted-foreground absolute right-2 -translate-y-1/2 text-[11px] whitespace-nowrap"
                [style.top.px]="$index * hourPx"
                >{{ label }}</span
              >
            }
          }
        </div>

        <!-- Hour and half-hour lines, under every column; also what pointer positions are measured against. -->
        <div
          #grid
          class="pointer-events-none relative"
          style="grid-row: 1; grid-column: 2 / -1"
          aria-hidden="true"
        >
          @for (label of hourLabels; track $index) {
            <div
              class="border-border absolute inset-x-0 border-t"
              [style.top.px]="$index * hourPx"
            ></div>
            <div
              class="border-border/50 absolute inset-x-0 border-t border-dashed"
              [style.top.px]="($index + 0.5) * hourPx"
            ></div>
          }
        </div>

        @for (day of headings(); track day.key; let column = $index) {
          <div
            class="relative border-l"
            role="group"
            style="grid-row: 1"
            [class.cursor-pointer]="slotGhost()?.column === column"
            [style.grid-column]="column + 2"
            [attr.aria-label]="day.label"
            (pointerdown)="onSlotPointerDown($event, column)"
          >
            @if (day.pastMinutes > 0) {
              <div
                class="bg-muted/40 pointer-events-none absolute inset-x-0 top-0"
                [style.height.px]="day.pastMinutes * pxPerMinute"
              ></div>
            }
            @for (block of blocksByColumn()[column]; track block.key) {
              <button
                type="button"
                class="group focus-visible:ring-ring absolute flex overflow-hidden rounded-md px-1.5 text-left text-xs leading-tight outline-none focus-visible:ring-2"
                [class]="block.tone"
                [class.flex-col]="!block.compact"
                [class.gap-1]="block.compact"
                [class.py-1]="!block.compact"
                [class.items-center]="block.compact"
                [class.cursor-grab]="block.canMove"
                [style.top.px]="block.top"
                [style.height.px]="block.height"
                [style.left]="block.left"
                [style.width]="block.width"
                [attr.aria-label]="block.label"
                (pointerdown)="onBookingPointerDown($event, block, 'move')"
                (click)="onBookingClick(block.segment.booking)"
              >
                @if (block.canResizeStart) {
                  <span
                    class="absolute inset-x-0 top-0 flex h-2 cursor-ns-resize justify-center pt-0.5"
                    data-edge="start"
                    (pointerdown)="onBookingPointerDown($event, block, 'resize-start')"
                  >
                    <span
                      class="h-0.5 w-5 rounded-full bg-current opacity-0 transition-opacity duration-150 ease-out"
                      [class.group-hover:opacity-60]="!block.dragged"
                    ></span>
                  </span>
                }
                <span class="truncate font-medium">{{ block.title }}</span>
                <span class="truncate opacity-85">{{ block.time }}</span>
                @if (block.canResizeEnd) {
                  <span
                    class="absolute inset-x-0 bottom-0 flex h-2 cursor-ns-resize items-end justify-center pb-0.5"
                    data-edge="end"
                    (pointerdown)="onBookingPointerDown($event, block, 'resize-end')"
                  >
                    <span
                      class="h-0.5 w-5 rounded-full bg-current opacity-0 transition-opacity duration-150 ease-out"
                      [class.group-hover:opacity-60]="!block.dragged"
                    ></span>
                  </span>
                }
              </button>
            }
            @for (ghost of ghostsByColumn()[column]; track ghost.key) {
              <div
                class="pointer-events-none absolute inset-x-0.5 z-20 flex flex-col overflow-hidden rounded-md px-1.5 py-1 text-xs leading-tight"
                [class]="ghost.tone"
                [style.top.px]="ghost.top"
                [style.height.px]="ghost.height"
                data-ghost
              >
                <span class="truncate font-medium">{{ ghost.title }}</span>
                <span class="truncate">{{ ghost.time }}</span>
                @if (ghost.duration) {
                  <span class="truncate opacity-85">{{ ghost.duration }}</span>
                }
              </div>
            }
            <!-- What a click here books, under a mouse or a press that hasn't become a drag. -->
            @if (slotGhost(); as ghost) {
              @if (ghost.column === column) {
                <div
                  class="text-primary pointer-events-none absolute inset-x-1 z-20 flex items-center gap-1 overflow-hidden rounded-md border border-dashed px-1.5 text-[11px] leading-none font-medium transition-[opacity,scale,background-color,border-color] duration-100 ease-out starting:opacity-0"
                  [class]="
                    ghost.pressed
                      ? 'border-primary bg-primary/15 motion-safe:scale-[0.98]'
                      : 'border-primary/60 bg-primary/5'
                  "
                  [style.top.px]="ghost.top"
                  [style.height.px]="ghost.height"
                  aria-hidden="true"
                  data-slot-ghost
                >
                  <ng-icon name="lucidePlus" class="shrink-0" />
                  <span class="truncate">{{ ghost.from }}</span>
                </div>
              }
            }
            @if (newSlot(); as slot) {
              @if (slot.column === column) {
                <div
                  class="bg-primary/20 border-primary text-foreground pointer-events-none absolute inset-x-0.5 z-20 flex overflow-hidden rounded-md border-2 border-dashed px-1 text-xs leading-tight"
                  [class]="slot.compact ? 'items-center' : 'flex-col py-0.5'"
                  [style.top.px]="slot.top"
                  [style.height.px]="slot.height"
                  data-new-slot
                >
                  @if (slot.compact) {
                    <span class="truncate">{{ slot.time }} · {{ slot.duration }}</span>
                  } @else {
                    <span class="truncate">{{ slot.time }}</span>
                    <span class="truncate opacity-75">{{ slot.duration }}</span>
                  }
                </div>
              }
            }
            @if (day.nowMinutes !== null) {
              <div
                class="pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-rose-600"
                [style.top.px]="day.nowMinutes * pxPerMinute"
                data-now
              >
                <span class="absolute -top-1 -left-1.5 size-2.5 rounded-full bg-rose-600"></span>
              </div>
            }
          </div>
        }
      </div>
    </div>

    <!-- Over the calendar rather than in it, so it stays in view however far it's scrolled. -->
    @if (!bookings()) {
      <div class="absolute inset-0 z-40 flex items-center justify-center">
        <hlm-spinner class="size-6" />
      </div>
    }
  `,
})
export class RoomCalendar {
  private readonly store = inject(OfficeStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly locale = inject(LOCALE_ID);
  private readonly document = inject(DOCUMENT);

  /** The days on show, as `YYYY-MM-DD`: a week, or one day on a phone. */
  readonly days = input.required<readonly string[]>();
  /** The room's bookings over those days, cancelled ones included; undefined while loading. */
  readonly bookings = input<readonly Booking[] | undefined>();

  /** A slot was clicked or dragged out, to book. */
  readonly slotPicked = output<PickedSlot>();
  /** A booking was clicked or tapped, to see or edit it. */
  readonly bookingOpened = output<Booking>();

  private readonly scroller = viewChild.required<ElementRef<HTMLElement>>('scroller');
  private readonly header = viewChild.required<ElementRef<HTMLElement>>('header');
  private readonly grid = viewChild.required<ElementRef<HTMLElement>>('grid');
  private readonly surface = viewChild.required<ElementRef<HTMLElement>>('surface');

  protected readonly hourPx = HOUR_PX;
  protected readonly pxPerMinute = PX_PER_MINUTE;
  protected readonly dayHeight = DAY_MINUTES * PX_PER_MINUTE;
  protected readonly hourLabels = hourLabels(this.locale);

  protected readonly drag = new CalendarDrag({
    firstDay: () => this.days()[0]!,
    timeZone: () => this.store.timeZone(),
    now: () => this.store.now(),
    taken: () => this.spans(),
  });
  /**
   * Where a mouse is over the grid, for the slot a click there would book, and
   * whether it's over a slot at all, not a booking or the hours; null while a
   * press is down, or for a touch.
   */
  private readonly hover = signal<{ point: GridPoint; overSlot: boolean } | null>(null);
  /** The pointer last seen, to follow when the calendar scrolls under it. */
  private pointer: PointerAt | null = null;
  /** How far each frame a drag at the top or bottom edge scrolls the calendar. */
  private scrollSpeed = 0;
  private scrollFrame: number | null = null;
  private readonly pending = signal<ReadonlyMap<string, Pending>>(new Map());
  /** Set when a booking was dragged, so the click that ends the drag doesn't open it too. */
  private dragged = false;
  /**
   * A slot picked as the pointer came up, handed over on the click that
   * follows, as a booking opens on its click. The booking form would take
   * that click for one outside it, and close, if it opened any sooner.
   */
  private picked: PickedSlot | null = null;
  /** Counts down a finger's hold, until it can drag. */
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  /** Waits for the click after a long press, which may not come. */
  private clickTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly stopTimersOnDestroy = inject(DestroyRef).onDestroy(() => {
    this.stopAutoScroll();
    this.stopHold();
    this.stopClickWait();
  });

  /**
   * Once a finger is dragging, the page mustn't scroll under it. Only a
   * listener that isn't passive can stop that, which a template's can't say.
   */
  private readonly holdPageStill = afterNextRender(() => {
    const surface = this.surface().nativeElement;
    const still = (event: TouchEvent) => {
      if (this.drag.active() && !this.drag.waiting() && event.cancelable) event.preventDefault();
    };
    surface.addEventListener('touchmove', still, { passive: false });
    this.destroyRef.onDestroy(() => surface.removeEventListener('touchmove', still));
  });

  // Open on the current time when today is on show, otherwise on the morning.
  private readonly openOnNow = afterNextRender(() => {
    const today = this.headings().find((day) => day.today);
    const minutes = today ? Math.max(today.nowMinutes! - 90, 0) : MORNING_MINUTES;
    this.scroller().nativeElement.scrollTop = minutes * PX_PER_MINUTE;
  });

  protected readonly columnsTemplate = computed(
    () => `3.5rem repeat(${this.days().length}, minmax(0, 1fr))`,
  );

  protected readonly label = computed(() => {
    const days = this.days();
    const zone = this.store.timeZone();
    const first = formatDay(this.locale, zone, days[0]!);
    return days.length === 1
      ? `Bookings on ${first}`
      : `Bookings from ${first} to ${formatDay(this.locale, zone, days[days.length - 1]!)}`;
  });

  protected readonly headings = computed(() => {
    const zone = this.store.timeZone();
    const today = this.store.today();
    const now = this.store.now();
    return this.days().map((key) => {
      const { start, end } = dayKeyBounds(key, zone);
      return {
        key,
        ...dayHeading(this.locale, zone, key),
        label: formatDay(this.locale, zone, key),
        today: key === today,
        nowMinutes: key === today ? minutesIntoDay(key, now, zone) : null,
        pastMinutes: end <= now ? DAY_MINUTES : start < now ? minutesIntoDay(key, now, zone) : 0,
      };
    });
  });

  private readonly list = computed(() => this.bookings() ?? []);

  /** The bookings on show, at the times they're shown: a change on its way shows where it's going. */
  private readonly spans = computed<(CalendarSpan & { held: boolean; pending: boolean })[]>(() => {
    const pending = this.pending();
    return this.list()
      .filter((booking) => booking.status !== 'cancelled' && booking.status !== 'released')
      .map((booking) => {
        const change = pending.get(booking.id);
        if (change && change.version === booking.updatedAt.toMillis()) {
          return { booking, ...change.target, held: true, pending: !change.settled };
        }
        const stored = { start: booking.start.toMillis(), end: booking.end.toMillis() };
        return { booking, ...stored, held: false, pending: false };
      });
  });

  protected readonly blocksByColumn = computed<Block[][]>(() => {
    const zone = this.store.timeZone();
    const time = this.store.formatTime();
    const viewer = {
      userId: this.store.currentUserId(),
      canManageBookings: this.store.canManageBookings(),
      now: this.store.now(),
    };
    // The booking being dragged keeps its place, as an outline, and keeps the
    // pointer: its ghost is drawn separately.
    const dragged = this.drag.preview()?.booking?.id;
    // Held by a finger, ready to move.
    const lifted = this.drag.lifted()?.id;
    const spans = new Map(this.spans().map((span) => [span.booking.id, span]));
    const columns: Block[][] = this.days().map(() => []);
    for (const segment of layoutSpans([...spans.values()], this.days(), zone)) {
      const { booking } = segment;
      const { held, pending } = spans.get(booking.id)!;
      // A booking showing a change on its way waits for it before it can be dragged again.
      const access = bookingAccess(booking, viewer);
      const canMove = access.canMove && !held;
      const minutes = segment.bottom - segment.top;
      const title = booking.title || 'Untitled meeting';
      const range = `${time(segment.start)} – ${time(segment.end)}`;
      const by =
        booking.source === 'google'
          ? 'from Google Calendar'
          : `booked by ${booking.organizer.name}`;
      const tone =
        booking.id === dragged
          ? TONES.origin
          : booking.id === lifted
            ? `${TONES.dragging} motion-safe:scale-[1.02]`
            : booking.status === 'ended'
              ? TONES.ended
              : booking.source === 'google'
                ? TONES.google
                : access.canEdit
                  ? TONES.own
                  : TONES.other;
      columns[segment.column]!.push({
        key: `${booking.id}:${segment.column}`,
        segment,
        title,
        time: range,
        label: `${title}, ${range}, ${by}`,
        tone: pending ? `${tone} motion-safe:animate-pulse` : tone,
        top: segment.top * PX_PER_MINUTE + 1,
        height: Math.max(minutes * PX_PER_MINUTE - 2, 18),
        left: `calc(${(segment.lane / segment.lanes) * 100}% + 2px)`,
        width: `calc(${100 / segment.lanes}% - 6px)`,
        compact: minutes < COMPACT_MINUTES,
        canMove,
        canResizeStart: canMove && segment.startsHere,
        canResizeEnd: access.canEdit && !held && segment.endsHere,
        dragged: booking.id === dragged,
      });
    }
    return columns;
  });

  /** The dragged booking at the time it would take, red when it can't. */
  protected readonly ghostsByColumn = computed<Ghost[][]>(() => {
    const columns: Ghost[][] = this.days().map(() => []);
    const preview = this.drag.preview();
    const booking = preview?.booking;
    if (!preview || !booking) return columns;
    const time = this.store.formatTime();
    const invalid = spanProblem(preview, booking, this.list(), this.store.now()) !== null;
    const span = { booking, start: preview.start, end: preview.end };
    for (const segment of layoutSpans([span], this.days(), this.store.timeZone())) {
      columns[segment.column]!.push({
        key: `${booking.id}:${segment.column}`,
        title: booking.title || 'Untitled meeting',
        time: `${time(preview.start)} – ${time(preview.end)}`,
        duration:
          this.drag.dragging() === 'move' ? null : formatDuration(preview.start, preview.end),
        tone: invalid ? TONES.invalid : TONES.dragging,
        top: segment.top * PX_PER_MINUTE + 1,
        height: Math.max((segment.bottom - segment.top) * PX_PER_MINUTE - 2, 18),
      });
    }
    return columns;
  });

  /** The slot being dragged out for a new booking. */
  protected readonly newSlot = computed(() => {
    const preview = this.drag.preview();
    return preview && !preview.booking ? this.place(preview) : null;
  });

  /**
   * What a click books, shown under a mouse, and pressed in while a press on
   * it is down. Nothing for a role that can't book.
   */
  protected readonly slotGhost = computed(() => {
    if (!this.store.canBook()) return null;
    const pressed = this.drag.pressed();
    const hover = this.hover();
    const slot = pressed ?? (hover?.overSlot ? this.drag.slotAt(hover.point) : null);
    return slot && { ...this.place(slot), pressed: pressed !== null };
  });

  /** The cursor all over the calendar while something is dragged, whatever it's over. */
  protected readonly dragCursor = computed(() => {
    const kind = this.drag.dragging();
    if (!kind) return '';
    return kind === 'move'
      ? 'cursor-grabbing **:cursor-grabbing'
      : 'cursor-ns-resize **:cursor-ns-resize';
  });

  protected onSlotPointerDown(event: PointerEvent, column: number): void {
    this.picked = null;
    this.stopClickWait();
    if (event.button !== 0 || !this.store.canBook()) return;
    const point = this.locate(event);
    // Nothing to book in the past.
    if (!this.drag.slotAt(point)) return;
    this.dragged = false;
    this.press(event);
    this.drag.begin('create', event, point, { column }, { held: needsHold(event) });
    this.startHold(event);
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
  }

  protected onBookingPointerDown(event: PointerEvent, block: Block, kind: DragKind): void {
    // Never start a new booking from a press on one; a booking that can't move still opens on click.
    event.stopPropagation();
    this.picked = null;
    this.stopClickWait();
    if (event.button !== 0) return;
    this.dragged = false;
    const allowed = kind === 'resize-end' ? block.canResizeEnd : block.canMove;
    if (!allowed) return;
    this.press(event);
    this.drag.begin(
      kind,
      event,
      this.locate(event),
      { booking: block.segment.booking, column: block.segment.column },
      { held: needsHold(event) },
    );
    this.startHold(event);
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
  }

  protected onPointerMove(event: PointerEvent): void {
    this.pointer = event;
    const waiting = this.drag.waiting();
    this.drag.move(event, this.locate(event));
    // A finger that moved before it was held is scrolling the page.
    if (waiting && !this.drag.active()) this.stopHold();
    if (this.drag.waiting()) return;
    if (this.drag.active()) {
      this.followEdges(event.clientY);
      return;
    }
    // A touch has no hover.
    this.hover.set(
      event.pointerType === 'touch'
        ? null
        : { point: this.locate(event), overSlot: this.overSlot(event.target) },
    );
  }

  protected onPointerLeave(): void {
    this.hover.set(null);
  }

  /** The calendar moved under a pointer that didn't: a drag or a hover follows the grid. */
  protected onScroll(): void {
    const pointer = this.pointer;
    if (!pointer) return;
    this.drag.move(pointer, this.locate(pointer));
    if (!this.hover()) return;
    // A booking may have scrolled in under it, or on by.
    const under = this.document.elementFromPoint(pointer.clientX, pointer.clientY);
    this.hover.set({ point: this.locate(pointer), overSlot: this.overSlot(under) });
  }

  protected onPointerUp(event: PointerEvent): void {
    // A finger held long enough to drag: the phone may send no click after it.
    const held = needsHold(event) && this.drag.active() && !this.drag.waiting();
    const result = this.drag.end(event);
    // Another finger lifting leaves the press that's still down, and its hold, alone.
    if (!this.drag.active()) {
      this.stopAutoScroll();
      this.stopHold();
    }
    if (!result) return;
    if (result.kind === 'pick') {
      this.picked = { start: result.start, end: result.end };
      if (held) this.clickTimer = setTimeout(() => this.onGridClick(), CLICK_WAIT_MS);
      return;
    }
    this.dragged = true;
    void this.change(result.booking, { start: result.start, end: result.end });
  }

  protected onGridClick(): void {
    this.stopClickWait();
    const picked = this.picked;
    this.picked = null;
    if (picked) this.slotPicked.emit(picked);
  }

  protected onBookingClick(booking: Booking): void {
    if (this.dragged) {
      this.dragged = false;
      return;
    }
    this.bookingOpened.emit(booking);
  }

  protected cancelDrag(): void {
    // Escape mid-drag: the pointer still comes up on the booking, which mustn't open.
    if (this.drag.moved()) this.dragged = true;
    this.stopAutoScroll();
    this.stopHold();
    this.drag.cancel();
  }

  /** A long press on a phone brings up its menu; not while it's dragging here. */
  protected onContextMenu(event: Event): void {
    if (this.drag.active()) event.preventDefault();
  }

  /** A finger's press can drag once it's been held still for {@link HOLD_MS}. */
  private startHold(event: PointerEvent): void {
    this.stopHold();
    if (!needsHold(event)) return;
    // Whatever ends the press stops the timer, so the press is still down when it fires.
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null;
      this.drag.arm();
      // A buzz says it's picked up, where the phone can.
      navigator.vibrate?.(10);
    }, HOLD_MS);
  }

  private stopHold(): void {
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }

  private stopClickWait(): void {
    if (this.clickTimer !== null) clearTimeout(this.clickTimer);
    this.clickTimer = null;
  }

  /**
   * Whether a pointer over `target` is where a click picks a slot: over a day,
   * not the hours down the side, and not over a booking, which a click opens.
   * A short booking is drawn taller than its time, so the time under the
   * bottom of it can be free.
   */
  private overSlot(target: EventTarget | null): boolean {
    return (
      target instanceof Element && !!target.closest('[role="group"]') && !target.closest('button')
    );
  }

  /** A press begins a drag: the hover gives way to it. */
  private press(event: PointerEvent): void {
    this.pointer = event;
    this.hover.set(null);
  }

  /** Where a slot sits on the calendar, and what it says. */
  private place(slot: TimeSpan) {
    const zone = this.store.timeZone();
    const days = this.days();
    const column = days.findIndex((day) => dayKeyBounds(day, zone).end > slot.start);
    const top = minutesIntoDay(days[column]!, slot.start, zone);
    const bottom = minutesIntoDay(days[column]!, slot.end, zone);
    const time = this.store.formatTime();
    return {
      column,
      top: top * PX_PER_MINUTE,
      height: (bottom - top) * PX_PER_MINUTE,
      from: time(slot.start),
      time: `${time(slot.start)} – ${time(slot.end)}`,
      duration: formatDuration(slot.start, slot.end),
      compact: slot.end - slot.start < COMPACT_MINUTES * MINUTE,
    };
  }

  /** Scrolls the calendar while a drag is near its top or bottom, faster the nearer the edge. */
  private followEdges(clientY: number): void {
    const top = Math.max(this.header().nativeElement.getBoundingClientRect().bottom, 0);
    const bottom = Math.min(
      this.scroller().nativeElement.getBoundingClientRect().bottom,
      window.innerHeight,
    );
    const speed = (into: number) => Math.ceil(Math.min(into / EDGE_PX, 1) * MAX_SCROLL_PX);
    this.scrollSpeed =
      clientY < top + EDGE_PX
        ? -speed(top + EDGE_PX - clientY)
        : clientY > bottom - EDGE_PX
          ? speed(clientY - bottom + EDGE_PX)
          : 0;
    if (this.scrollSpeed !== 0 && this.scrollFrame === null) {
      this.scrollFrame = requestAnimationFrame(() => this.scrollStep());
    }
  }

  private scrollStep(): void {
    this.scrollFrame = null;
    if (this.scrollSpeed === 0) return;
    this.scroller().nativeElement.scrollTop += this.scrollSpeed;
    this.onScroll();
    this.scrollFrame = requestAnimationFrame(() => this.scrollStep());
  }

  private stopAutoScroll(): void {
    this.scrollSpeed = 0;
    if (this.scrollFrame !== null) cancelAnimationFrame(this.scrollFrame);
    this.scrollFrame = null;
  }

  private async change(booking: Booking, target: { start: number; end: number }): Promise<void> {
    if (target.start === booking.start.toMillis() && target.end === booking.end.toMillis()) return;
    const problem = spanProblem(target, booking, this.list(), this.store.now());
    if (problem) {
      toast.error(problem);
      return;
    }
    const version = booking.updatedAt.toMillis();
    this.setPending(booking.id, { version, target, settled: false });
    try {
      await this.store.updateBooking(booking.id, target);
      this.setPending(booking.id, { version, target, settled: true }, target);
    } catch (err) {
      this.setPending(booking.id, null, target);
      toast.error(bookingErrorMessage(err));
    }
  }

  /**
   * Shows `change` for a booking, or stops showing one. An answer passes the
   * `target` it answers: once the booking has caught up with a change it can
   * be dragged again, and a late answer for the earlier change mustn't touch
   * the later one.
   */
  private setPending(
    bookingId: string,
    change: Pending | null,
    answering?: Pending['target'],
  ): void {
    this.pending.update((pending) => {
      if (answering && pending.get(bookingId)?.target !== answering) return pending;
      const next = new Map(pending);
      if (change) next.set(bookingId, change);
      else next.delete(bookingId);
      return next;
    });
  }

  /** Which column, and how far into its day, a pointer is over. */
  private locate(event: PointerAt): GridPoint {
    const rect = this.grid().nativeElement.getBoundingClientRect();
    const count = this.days().length;
    const width = rect.width / count;
    const column = width > 0 ? Math.floor((event.clientX - rect.left) / width) : 0;
    return {
      column: Math.min(Math.max(column, 0), count - 1),
      minutes: Math.min(Math.max((event.clientY - rect.top) / PX_PER_MINUTE, 0), DAY_MINUTES),
    };
  }
}
