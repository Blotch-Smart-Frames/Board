import { Component } from '@angular/core';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';

/**
 * Stands in for the dashboard's cards while your boards load: the two
 * counts, the status breakdown and urgent tickets, and recent activity.
 */
@Component({
  selector: 'app-dashboard-skeleton',
  imports: [HlmCardImports, HlmSkeleton],
  host: { class: 'flex flex-col gap-6', role: 'status', 'aria-label': 'Loading dashboard' },
  template: `
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2" aria-hidden="true">
      @for (metric of metrics; track $index) {
        <div hlmCard>
          <div hlmCardContent class="flex items-start justify-between gap-3 pt-1">
            <div class="flex flex-col">
              <div class="flex h-4 items-center"><hlm-skeleton class="h-3 w-24" /></div>
              <div class="mt-1.5 flex h-9 items-center"><hlm-skeleton class="h-7 w-12" /></div>
              <div class="mt-1 flex h-4 items-center">
                <hlm-skeleton class="h-3" [style.width.rem]="metric" />
              </div>
            </div>
            <hlm-skeleton class="size-11 shrink-0 rounded-xl" />
          </div>
        </div>
      }
    </div>

    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2" aria-hidden="true">
      @for (panel of panels; track $index) {
        <div hlmCard>
          <div hlmCardHeader>
            <div class="flex items-center gap-2">
              <hlm-skeleton class="size-8 shrink-0 rounded-lg" />
              <div class="flex flex-col gap-1.5">
                <hlm-skeleton class="h-4 w-32" />
                <hlm-skeleton class="h-3.5 w-48" />
              </div>
            </div>
          </div>
          <div hlmCardContent class="flex flex-col gap-4">
            @for (width of panel; track $index) {
              <div class="flex flex-col gap-2">
                <hlm-skeleton class="h-3.5" [style.width.%]="width" />
                <hlm-skeleton class="h-2 rounded-full" />
              </div>
            }
          </div>
        </div>
      }
    </div>

    <div hlmCard aria-hidden="true">
      <div hlmCardHeader>
        <div class="flex items-center gap-2">
          <hlm-skeleton class="size-8 shrink-0 rounded-lg" />
          <div class="flex flex-col gap-1.5">
            <hlm-skeleton class="h-4 w-28" />
            <hlm-skeleton class="h-3.5 w-40" />
          </div>
        </div>
      </div>
      <div hlmCardContent class="flex flex-col gap-4">
        @for (width of activity; track $index) {
          <div class="flex items-start gap-3">
            <hlm-skeleton class="size-7 shrink-0 rounded-full" />
            <div class="flex flex-1 flex-col gap-2 pt-1">
              <hlm-skeleton class="h-3.5" [style.width.%]="width" />
              <hlm-skeleton class="h-3 w-24" />
            </div>
          </div>
        }
      </div>
    </div>
  `,
})
export class DashboardSkeleton {
  /** Each count's hint width, in rem. */
  protected readonly metrics = [12, 8];
  /** Each panel's rows, by how wide their titles are in percent. */
  protected readonly panels = [
    [45, 60, 35, 50],
    [70, 55, 80, 40],
  ];
  /** Each activity's text width, in percent. */
  protected readonly activity = [60, 45, 70];
}
