import { Component } from '@angular/core';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';

/**
 * Stands in for a room's list of bookings while they load: a few rows of a
 * time, a title, who booked it and buttons. It says nothing to screen
 * readers, so put it in something that says what's loading.
 */
@Component({
  selector: 'app-booking-list-skeleton',
  imports: [HlmSkeleton],
  host: { class: 'block', 'aria-hidden': 'true' },
  template: `
    <ul class="flex flex-col gap-3">
      @for (width of titleWidths; track $index) {
        <li class="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
          <div>
            <div class="flex h-6 items-center"><hlm-skeleton class="h-4 w-28" /></div>
            <div class="flex h-6 items-center">
              <hlm-skeleton class="h-4" [style.width.rem]="width" />
            </div>
            <div class="flex h-5 items-center"><hlm-skeleton class="h-3.5 w-36" /></div>
          </div>
          <div class="flex gap-2">
            <hlm-skeleton class="h-7 w-20 rounded-lg" />
            <hlm-skeleton class="h-7 w-28 rounded-lg" />
          </div>
        </li>
      }
    </ul>
  `,
})
export class BookingListSkeleton {
  /** One row for each, with a title this many rem wide. */
  protected readonly titleWidths = [10, 14, 8];
}
