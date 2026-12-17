import { Component, input } from '@angular/core';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { BookingListSkeleton } from '../booking-list-skeleton/booking-list-skeleton';

/**
 * Stands in for a room's page while the room loads: its name and status, the
 * day or week picker, and the calendar or list of bookings, whichever is on show.
 */
@Component({
  selector: 'app-room-skeleton',
  imports: [BookingListSkeleton, HlmSkeleton],
  host: { class: 'block', role: 'status', 'aria-label': 'Loading room' },
  template: `
    <div aria-hidden="true">
      <div class="mt-2 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div class="flex h-8 items-center"><hlm-skeleton class="h-6 w-40" /></div>
          <div class="flex h-5 items-center"><hlm-skeleton class="h-3.5 w-24" /></div>
          <hlm-skeleton class="mt-2 h-5 w-36 rounded-full" />
        </div>
        <hlm-skeleton class="h-8 w-20 rounded-lg" />
      </div>

      <div class="mt-6 flex flex-wrap items-center gap-2">
        <hlm-skeleton class="size-8 rounded-lg" />
        <hlm-skeleton class="h-8 w-16 rounded-lg" />
        <hlm-skeleton class="size-8 rounded-lg" />
        <div class="ml-2 flex h-7 items-center"><hlm-skeleton class="h-5 w-44" /></div>
        <hlm-skeleton class="ml-auto h-7 w-28 rounded-lg" />
      </div>
    </div>

    @if (view() === 'week') {
      <hlm-skeleton class="mt-4 h-[calc(100dvh-16rem)] min-h-96 rounded-lg" aria-hidden="true" />
    } @else {
      <app-booking-list-skeleton class="mt-4" />
    }
  `,
})
export class RoomSkeleton {
  /** Which of the room's views is on show. */
  readonly view = input<'week' | 'day'>('week');
}
