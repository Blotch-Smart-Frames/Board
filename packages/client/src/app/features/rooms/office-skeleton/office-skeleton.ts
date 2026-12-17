import { Component, input } from '@angular/core';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';

/**
 * Stands in for an office's page while it loads: its name and buttons, unless
 * those have loaded already, then the room filters and a few room cards.
 */
@Component({
  selector: 'app-office-skeleton',
  imports: [HlmCardImports, HlmSkeleton],
  host: { class: 'block', role: 'status', '[attr.aria-label]': 'label()' },
  template: `
    <div aria-hidden="true">
      @if (header()) {
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div class="flex h-8 items-center"><hlm-skeleton class="h-6 w-48" /></div>
            <div class="flex h-5 items-center"><hlm-skeleton class="h-3.5 w-32" /></div>
          </div>
          <div class="flex flex-wrap gap-2">
            <hlm-skeleton class="h-8 w-32 rounded-lg" />
            <hlm-skeleton class="h-8 w-28 rounded-lg" />
          </div>
        </div>
      }
      <div class="mt-6 flex flex-wrap gap-2">
        <hlm-skeleton class="h-7 w-24 rounded-lg" />
        <hlm-skeleton class="h-7 w-28 rounded-lg" />
      </div>
      <div class="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        @for (width of nameWidths; track $index) {
          <div hlmCard class="h-full">
            <div hlmCardHeader>
              <div class="flex h-5.5 items-center">
                <hlm-skeleton class="h-4" [style.width.rem]="width" />
              </div>
              <div class="flex h-5 items-center"><hlm-skeleton class="h-3.5 w-20" /></div>
            </div>
            <div hlmCardContent>
              <hlm-skeleton class="h-5 w-20 rounded-full" />
            </div>
            <div hlmCardFooter>
              <hlm-skeleton class="h-7 w-20 rounded-lg" />
            </div>
          </div>
        }
      </div>
    </div>
  `,
})
export class OfficeSkeleton {
  /** What's loading, for screen readers. */
  readonly label = input('Loading rooms');
  /** Whether to stand in for the office's name and buttons too. */
  readonly header = input(true);

  /** One room card for each, with a name this many rem wide. */
  protected readonly nameWidths = [8, 6, 9];
}
