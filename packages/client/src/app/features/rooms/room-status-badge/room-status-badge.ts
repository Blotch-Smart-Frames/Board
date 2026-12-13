import { Component, computed, input } from '@angular/core';
import type { RoomStatus } from '../data/room-time';

const TONE_CLASSES = {
  free: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100',
  busy: 'bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-100',
  'check-in': 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100',
  unknown: 'bg-muted text-muted-foreground',
} as const;

const DOT_CLASSES = {
  free: 'bg-emerald-600 dark:bg-emerald-400',
  busy: 'bg-rose-600 dark:bg-rose-400',
  'check-in': 'bg-amber-600 dark:bg-amber-400',
  unknown: 'bg-muted-foreground',
} as const;

/** "Free until 2:00 PM" and friends, colored by state, with the words carrying the meaning. */
@Component({
  selector: 'app-room-status-badge',
  host: { class: 'inline-flex' },
  template: `
    <span
      class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium"
      [class]="toneClass()"
    >
      <span class="size-1.5 rounded-full" [class]="dotClass()" aria-hidden="true"></span>
      {{ status().label }}
    </span>
  `,
})
export class RoomStatusBadge {
  readonly status = input.required<RoomStatus>();

  protected readonly toneClass = computed(() => TONE_CLASSES[this.status().tone]);
  protected readonly dotClass = computed(() => DOT_CLASSES[this.status().tone]);
}
