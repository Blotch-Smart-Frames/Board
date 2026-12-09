import { Component, input, output } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideBuilding2, lucidePlus } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import type { Office } from '../../../shared/types/board';

/** The offices you belong to, linking to each, with a button to add one. */
@Component({
  selector: 'app-office-list',
  imports: [HlmButton, HlmSpinner, NgIcon, RouterLink, RouterLinkActive],
  providers: [provideIcons({ lucideBuilding2, lucidePlus })],
  template: `
    <nav class="flex flex-col gap-2" aria-label="Offices">
      <div class="flex items-center justify-between">
        <h2 class="text-muted-foreground text-sm font-medium">Offices</h2>
        <button
          hlmBtn
          variant="ghost"
          size="icon"
          type="button"
          aria-label="New office"
          (click)="create.emit()"
        >
          <ng-icon name="lucidePlus" />
        </button>
      </div>
      @if (loading()) {
        <hlm-spinner class="size-4" />
      } @else {
        <ul class="flex flex-col gap-1">
          @for (office of offices(); track office.id) {
            <li>
              <a
                class="hover:bg-accent flex items-center gap-2 rounded-md px-2 py-1.5 text-sm"
                routerLinkActive="bg-accent text-accent-foreground font-medium"
                ariaCurrentWhenActive="page"
                [routerLink]="['/rooms', office.id]"
              >
                <ng-icon name="lucideBuilding2" class="shrink-0" />
                <span class="truncate">{{ office.name }}</span>
              </a>
            </li>
          }
        </ul>
      }
    </nav>
  `,
})
export class OfficeList {
  readonly offices = input.required<Office[]>();
  readonly loading = input(false);
  readonly create = output<void>();
}
