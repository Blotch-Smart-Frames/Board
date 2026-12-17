import { Component, computed, input } from '@angular/core';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';

/** How wide each row's name is, varied so the rows read as names rather than bars. */
const NAME_WIDTHS = ['70%', '50%', '85%', '60%', '40%'];

/**
 * Stands in for a sidebar's list of links, such as offices or boards, while it
 * loads: rows of an icon and a name. Give the gap between rows as a class.
 */
@Component({
  selector: 'app-nav-list-skeleton',
  imports: [HlmSkeleton],
  host: { class: 'flex flex-col', role: 'status', '[attr.aria-label]': 'label()' },
  template: `
    @for (width of nameWidths(); track $index) {
      <div class="flex items-center gap-2" [class]="rowClass()" aria-hidden="true">
        <hlm-skeleton class="size-4 shrink-0 rounded-sm" />
        <hlm-skeleton class="h-3.5" [style.width]="width" />
      </div>
    }
  `,
})
export class NavListSkeleton {
  /** What's loading, for screen readers: "Loading offices". */
  readonly label = input.required<string>();
  readonly rows = input(3);
  /** Each row's height and padding, matching the links that replace it. */
  readonly rowClass = input('h-8 px-2');

  protected readonly nameWidths = computed(() =>
    Array.from({ length: this.rows() }, (_, i) => NAME_WIDTHS[i % NAME_WIDTHS.length]),
  );
}
