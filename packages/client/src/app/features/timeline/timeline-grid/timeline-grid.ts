import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { TimelineScaleService } from '../data/timeline-scale.service';
import { type ScrollState } from '../timeline-header/timeline-header';
import { TimelineContent } from './timeline-content/timeline-content';
import { TimelineSidebar } from './timeline-sidebar/timeline-sidebar';
import type { TimelineItemData, TimelineRow, TimelineSpan } from '../data/timeline-data';
import type { Label, Sprint, Task } from '../../../shared/types/board';

const ROW_HEIGHT_PX = 48;
const HEADER_HEIGHT_PX = 40;
const SIDEBAR_WIDTH_PX = 200;
const EDGE_THRESHOLD_PX = 200;

/**
 * The scrollable grid: the row-title sidebar plus the (much wider) time axis,
 * with near-edge scroll detection that grows the visible date range.
 *
 * The range starts a few days before the day the grid opens at, so it opens
 * scrolled part-way in, with room to scroll back. The sidebar sticks to the
 * left edge, so the row titles stay in view however far the time axis is
 * scrolled, and the scroll offset is then also the time axis's offset at the
 * sidebar's right edge.
 */
@Component({
  selector: 'app-timeline-grid',
  imports: [TimelineContent, TimelineSidebar],
  template: `
    <!-- /* v8 ignore start -- scroll listener wrapper is exercised via test fixtures but V8 attributes coverage inconsistently @preserve */ -->
    <div
      #scrollContainer
      class="bg-card mx-4 mt-4 flex-1 overflow-auto rounded-md border"
      (scroll)="onScroll()"
    >
      <!-- /* v8 ignore stop -- @preserve */ -->
      <div class="flex w-fit min-w-full">
        <app-timeline-sidebar
          class="bg-card sticky left-0 z-20"
          [rows]="rows()"
          [widthPx]="sidebarWidth"
          [rowHeightPx]="rowHeight"
          [headerHeightPx]="headerHeight"
        />

        <app-timeline-content
          [rows]="rows()"
          [items]="items()"
          [labels]="labels()"
          [sprints]="sprints()"
          [scrollState]="scrollState()"
          [rowHeightPx]="rowHeight"
          [headerHeightPx]="headerHeight"
          (viewTask)="viewTask.emit($event)"
          (taskMoved)="taskMoved.emit($event)"
          (taskResized)="taskResized.emit($event)"
        />
      </div>
    </div>
  `,
})
export class TimelineGrid {
  protected readonly scale = inject(TimelineScaleService);
  private readonly injector = inject(Injector);

  readonly rows = input.required<TimelineRow[]>();
  readonly items = input.required<TimelineItemData[]>();
  readonly labels = input<Label[]>([]);
  readonly sprints = input<Sprint[]>([]);

  readonly viewTask = output<Task>();
  readonly taskMoved = output<{ id: string; span: TimelineSpan; rowId: string | null }>();
  readonly taskResized = output<{ id: string; span: TimelineSpan }>();

  protected readonly sidebarWidth = SIDEBAR_WIDTH_PX;
  protected readonly rowHeight = ROW_HEIGHT_PX;
  protected readonly headerHeight = HEADER_HEIGHT_PX;

  /* v8 ignore start -- Angular's viewChild signal getter is not tracked as invoked by V8 in tests @preserve */
  private readonly scrollContainer =
    viewChild.required<ElementRef<HTMLDivElement>>('scrollContainer');
  /* v8 ignore stop -- @preserve */
  protected readonly scrollState = signal<ScrollState>({ scrollLeft: 0, viewportWidth: 0 });

  /** Set from an expansion until the days it adds are drawn, so one scroll adds them once. */
  private isExpanding = false;

  constructor() {
    afterNextRender(() => this.scrollToOpeningDay());

    effect((onCleanup) => {
      const el = this.scrollContainer().nativeElement;
      /* v8 ignore next -- ResizeObserver callback never fires under jsdom @preserve */
      const observer = new ResizeObserver(() => this.syncScrollState());
      observer.observe(el);
      onCleanup(() => observer.disconnect());
    });
  }

  /**
   * Scrolls to the opening day, once the range reaches far enough past it to
   * fill the viewport. A viewport wider than the default range past the
   * opening day would otherwise hold the scroll short of it, so the range first
   * grows forward by the days missing.
   */
  private scrollToOpeningDay(): void {
    const el = this.scrollContainer().nativeElement;
    const spareRightPx =
      SIDEBAR_WIDTH_PX + this.scale.totalWidthPx() - this.scale.openingOffsetPx() - el.clientWidth;
    if (spareRightPx < EDGE_THRESHOLD_PX) {
      const missingPx = EDGE_THRESHOLD_PX - spareRightPx;
      this.scale.expandFuture(Math.ceil(missingPx / this.scale.dayWidthPx()));
      afterNextRender(() => this.scrollToOpeningDay(), { injector: this.injector });
      return;
    }
    el.scrollLeft = this.scale.openingOffsetPx();
    this.syncScrollState();
  }

  protected onScroll(): void {
    this.syncScrollState();
    this.maybeExpand();
  }

  private syncScrollState(): void {
    const el = this.scrollContainer().nativeElement;
    this.scrollState.set({ scrollLeft: el.scrollLeft, viewportWidth: el.clientWidth });
  }

  private maybeExpand(): void {
    if (this.isExpanding) return;
    const el = this.scrollContainer().nativeElement;
    const { scrollLeft, scrollWidth, clientWidth } = el;
    if (scrollWidth <= clientWidth) return;

    // A scroll that reaches the very start (scrollLeft 0) counts too: from
    // there a further scroll back can't move, so it would fire no scroll event.
    if (scrollLeft < EDGE_THRESHOLD_PX) {
      this.expandPast();
    } else if (scrollWidth - scrollLeft - clientWidth < EDGE_THRESHOLD_PX) {
      this.scale.expandFuture();
      this.holdUntilDrawn();
    }
  }

  /**
   * Prepended days push what was in view to the right, so once they're drawn
   * this scrolls right by their width to keep it in place. The width comes from
   * the range rather than a layout measurement, and is added to the scroll
   * offset of that moment, so a scroll that lands in between is kept.
   */
  private expandPast(): void {
    const startBefore = this.scale.range().start;
    this.scale.expandPast();
    const addedPx = this.scale.valueToPixels(startBefore - this.scale.range().start);
    this.holdUntilDrawn(() => {
      this.scrollContainer().nativeElement.scrollLeft += addedPx;
      this.syncScrollState();
    });
  }

  /** Holds off further expansion until the added days are drawn, then runs `then`. */
  private holdUntilDrawn(then?: () => void): void {
    this.isExpanding = true;
    afterNextRender(
      () => {
        then?.();
        this.isExpanding = false;
      },
      { injector: this.injector },
    );
  }
}
