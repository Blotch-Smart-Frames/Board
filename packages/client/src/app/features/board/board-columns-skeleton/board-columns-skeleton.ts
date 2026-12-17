import { Component, input } from '@angular/core';
import { HlmCard } from '@spartan-ng/helm/card';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';

/**
 * Stands in for a board's lists while they load: a few columns of task cards,
 * and the label and assignee filters above them unless those are on show.
 */
@Component({
  selector: 'app-board-columns-skeleton',
  imports: [HlmCard, HlmSkeleton],
  host: { class: 'flex flex-col', role: 'status', 'aria-label': 'Loading lists' },
  template: `
    @if (filters()) {
      <div class="flex gap-2 px-4 py-2" aria-hidden="true">
        <hlm-skeleton class="h-8 w-24 rounded-lg" />
        <hlm-skeleton class="h-8 w-28 rounded-lg" />
      </div>
    }
    <div
      class="flex min-h-0 flex-1 items-start gap-4 overflow-hidden"
      [class.p-4]="filters()"
      aria-hidden="true"
    >
      @for (column of columns; track $index) {
        <div class="bg-muted/60 flex w-72 shrink-0 flex-col rounded-lg">
          <div class="flex h-12 items-center px-3">
            <hlm-skeleton class="bg-foreground/10 h-4" [style.width.rem]="column.titleWidth" />
          </div>
          <div class="flex flex-col gap-2 p-2 pt-0">
            @for (width of column.taskWidths; track $index) {
              <div hlmCard class="gap-2 p-3">
                <hlm-skeleton class="h-3.5" [style.width.%]="width" />
                <hlm-skeleton class="h-3 w-1/3" />
              </div>
            }
          </div>
        </div>
      }
    </div>
  `,
})
export class BoardColumnsSkeleton {
  /**
   * Whether to stand in for the filters above the lists too, and the padding
   * around them: for when the board itself hasn't loaded.
   */
  readonly filters = input(false);

  /** Each column's title width in rem, and its task titles' widths in percent. */
  protected readonly columns = [
    { titleWidth: 6, taskWidths: [80, 55, 70] },
    { titleWidth: 8, taskWidths: [65, 85] },
    { titleWidth: 5, taskWidths: [75, 60, 90, 50] },
  ];
}
