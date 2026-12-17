import { Component, DestroyRef, effect, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideBuilding2, lucidePlus } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmEmptyImports } from '@spartan-ng/helm/empty';
import type { CreateOfficeInput } from '../../../shared/types/board';
import { OfficeStore } from '../data/office.store';
import { OfficesStore } from '../data/offices.store';
import { OfficeFormDialog } from '../office-form-dialog/office-form-dialog';
import { OfficeList } from '../office-list/office-list';
import { OfficeSkeleton } from '../office-skeleton/office-skeleton';
import { OfficeView } from '../office-view/office-view';
import { RoomSchedule } from '../room-schedule/room-schedule';

/**
 * Meeting rooms, at `rooms`, `rooms/:officeId` and `rooms/:officeId/:roomId`:
 * the organization's offices down the side and, beside them, the selected
 * office's rooms or one room's schedule. `rooms` on its own opens the first
 * office.
 */
@Component({
  selector: 'app-rooms-page',
  imports: [
    HlmButton,
    HlmEmptyImports,
    NgIcon,
    OfficeFormDialog,
    OfficeList,
    OfficeSkeleton,
    OfficeView,
    RoomSchedule,
  ],
  providers: [OfficeStore, provideIcons({ lucideBuilding2, lucidePlus })],
  template: `
    <div class="flex h-full min-h-0 flex-col md:flex-row">
      <aside class="border-b p-4 md:w-64 md:shrink-0 md:border-r md:border-b-0">
        <app-office-list
          [offices]="offices.offices()"
          [loading]="offices.isLoading()"
          [canCreate]="offices.canCreate()"
          (create)="createDialog.open()"
        />
      </aside>
      <section class="min-w-0 flex-1 overflow-y-auto p-6">
        @if (officeStore.roomId()) {
          <app-room-schedule />
        } @else if (officeStore.officeId()) {
          <app-office-view />
        } @else if (offices.isLoading() || offices.offices().length > 0) {
          <app-office-skeleton />
        } @else {
          <hlm-empty class="mt-10">
            <hlm-empty-header>
              <hlm-empty-media variant="icon">
                <ng-icon name="lucideBuilding2" />
              </hlm-empty-media>
              <div hlmEmptyTitle>Meeting rooms</div>
              <div hlmEmptyDescription>
                @if (offices.canCreate()) {
                  Create an office, add its meeting rooms, and everyone in the organization can see
                  when each room is free.
                } @else {
                  This organization has no offices yet. Someone whose role manages offices can
                  create one.
                }
              </div>
            </hlm-empty-header>
            @if (offices.canCreate()) {
              <div hlmEmptyContent>
                <button hlmBtn type="button" (click)="createDialog.open()">
                  <ng-icon name="lucidePlus" class="mr-2" />
                  Create an office
                </button>
              </div>
            }
          </hlm-empty>
        }
      </section>
    </div>

    <app-office-form-dialog
      #createDialog
      heading="New office"
      submitLabel="Create"
      [saveHandler]="createOffice"
    />
  `,
})
export class RoomsPage {
  protected readonly offices = inject(OfficesStore);
  protected readonly officeStore = inject(OfficeStore);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  /**
   * How many offices are being created. A new office joins the list as soon
   * as it's written here, before the server has it, and the rules refuse a
   * read of an office the server doesn't have yet. So no office opens on its
   * own while one is being created, and the new one opens once it's saved.
   */
  private readonly creating = signal(0);

  constructor() {
    effect(() => {
      const first = this.offices.offices()[0];
      if (!this.officeStore.officeId() && first && !this.creating()) {
        void this.router.navigate(['/rooms', first.id], { replaceUrl: true });
      }
    });
  }

  protected readonly createOffice = async (office: CreateOfficeInput): Promise<void> => {
    this.creating.update((count) => count + 1);
    try {
      const officeId = await this.offices.createOffice(office);
      // Someone who has moved on while the office was saving stays where they went.
      if (!this.destroyRef.destroyed) await this.router.navigate(['/rooms', officeId]);
    } finally {
      this.creating.update((count) => count - 1);
    }
  };
}
