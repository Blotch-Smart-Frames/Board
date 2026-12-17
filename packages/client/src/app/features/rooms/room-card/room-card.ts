import { Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucidePencil, lucidePlus, lucideQrCode, lucideTrash2 } from '@ng-icons/lucide';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HoldToConfirm } from '../../../shared/components/hold-to-confirm/hold-to-confirm';
import { roomFacilities, type OfficeFacilities, type Room } from '../../../shared/types/board';
import type { RoomStatus } from '../data/room-time';
import { RoomStatusBadge } from '../room-status-badge/room-status-badge';

/**
 * A room: whether it's free, its details, a link to its schedule and a Book
 * button. Those who set up rooms also get door display, edit and
 * hold-to-delete buttons.
 */
@Component({
  selector: 'app-room-card',
  imports: [
    HlmBadge,
    HlmButton,
    HlmCardImports,
    HoldToConfirm,
    NgIcon,
    RoomStatusBadge,
    RouterLink,
  ],
  providers: [provideIcons({ lucidePencil, lucidePlus, lucideQrCode, lucideTrash2 })],
  template: `
    <article hlmCard class="h-full">
      <div hlmCardHeader>
        <h3 hlmCardTitle>
          <a class="hover:underline" [routerLink]="['/rooms', officeId(), room().id]">{{
            room().name
          }}</a>
        </h3>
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
              [attr.aria-label]="'Door display for ' + room().name"
              (click)="door.emit()"
            >
              <ng-icon name="lucideQrCode" />
            </button>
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
      <div hlmCardContent class="flex flex-col gap-3">
        @if (status(); as status) {
          <app-room-status-badge [status]="status" />
        }
        @if (roomFacilities().length > 0) {
          <ul class="flex flex-wrap gap-1" aria-label="Facilities">
            @for (facility of roomFacilities(); track facility.key) {
              <li hlmBadge variant="outline">{{ facility.label }}</li>
            }
          </ul>
        }
      </div>
      @if (canBook()) {
        <div hlmCardFooter>
          <button
            hlmBtn
            variant="outline"
            size="sm"
            type="button"
            [attr.aria-label]="'Book ' + room().name"
            (click)="book.emit()"
          >
            <ng-icon name="lucidePlus" class="mr-2" />
            Book
          </button>
        </div>
      }
    </article>
  `,
})
export class RoomCard {
  readonly room = input.required<Room>();
  readonly officeId = input.required<string>();
  readonly status = input<RoomStatus>();
  /** Whether to offer the room's door, edit and delete buttons. */
  readonly canManage = input(false);
  /** Whether to offer to book the room. */
  readonly canBook = input(true);
  /** The office's own facilities, to name the ones the room has. */
  readonly facilities = input<OfficeFacilities>({});
  readonly edit = output<void>();
  readonly remove = output<void>();
  /** Open the room's door display settings: display keys and its QR code. */
  readonly door = output<void>();
  readonly book = output<void>();

  protected readonly roomFacilities = computed(() =>
    roomFacilities(this.room(), this.facilities()),
  );
}
