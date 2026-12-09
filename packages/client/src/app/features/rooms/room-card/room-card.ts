import { Component, input, output } from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucidePencil, lucideTrash2 } from '@ng-icons/lucide';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HoldToConfirm } from '../../../shared/components/hold-to-confirm/hold-to-confirm';
import { ROOM_AMENITY_LABELS, type Room } from '../../../shared/types/board';

/** A room's details. Admins also get edit and hold-to-delete buttons. */
@Component({
  selector: 'app-room-card',
  imports: [HlmBadge, HlmButton, HlmCardImports, HoldToConfirm, NgIcon],
  providers: [provideIcons({ lucidePencil, lucideTrash2 })],
  template: `
    <article hlmCard class="h-full">
      <div hlmCardHeader>
        <h3 hlmCardTitle>{{ room().name }}</h3>
        <p hlmCardDescription>
          Seats {{ room().capacity }}
          @if (room().floor) {
            · {{ room().floor }}
          }
        </p>
        @if (canManage()) {
          <div hlmCardAction class="flex gap-1">
            <button
              hlmBtn
              variant="ghost"
              size="icon"
              type="button"
              [attr.aria-label]="'Edit ' + room().name"
              (click)="edit.emit()"
            >
              <ng-icon name="lucidePencil" />
            </button>
            <button
              hlmBtn
              variant="ghost"
              size="icon"
              type="button"
              class="relative isolate overflow-hidden"
              [attr.aria-label]="'Hold to delete ' + room().name"
              appHoldToConfirm
              (confirmed)="remove.emit()"
            >
              <span
                class="hold-to-confirm-fill bg-destructive/25 dark:bg-destructive/35 absolute inset-0 -z-10"
                aria-hidden="true"
              ></span>
              <ng-icon name="lucideTrash2" />
            </button>
          </div>
        }
      </div>
      @if (room().amenities.length > 0) {
        <div hlmCardContent>
          <ul class="flex flex-wrap gap-1" aria-label="Equipment">
            @for (amenity of room().amenities; track amenity) {
              <li hlmBadge variant="outline">{{ amenityLabels[amenity] }}</li>
            }
          </ul>
        </div>
      }
    </article>
  `,
})
export class RoomCard {
  readonly room = input.required<Room>();
  readonly canManage = input(false);
  readonly edit = output<void>();
  readonly remove = output<void>();

  protected readonly amenityLabels = ROOM_AMENITY_LABELS;
}
