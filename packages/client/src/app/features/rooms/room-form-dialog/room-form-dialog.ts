import { Component, input, signal, viewChild } from '@angular/core';
import {
  FormField,
  form,
  max,
  maxLength,
  min,
  required,
  submit,
  validate,
} from '@angular/forms/signals';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import {
  ROOM_AMENITIES,
  ROOM_AMENITY_LABELS,
  type CreateRoomInput,
  type RoomAmenity,
} from '../../../shared/types/board';

type RoomFormModel = {
  name: string;
  capacity: number;
  floor: string;
  amenities: RoomAmenity[];
};

const EMPTY_ROOM: RoomFormModel = { name: '', capacity: 4, floor: '', amenities: [] };

/**
 * Create or edit a room's details. Opened with `open()`; runs the parent's
 * `saveHandler`, closing on success and showing an error on failure.
 */
@Component({
  selector: 'app-room-form-dialog',
  imports: [HlmDialogImports, HlmButton, HlmFieldImports, HlmInput, HlmSpinner, FormField],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="sm:max-w-sm">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>{{ heading() }}</h3>
        </hlm-dialog-header>

        <form class="flex flex-col gap-4 py-2" (submit)="$event.preventDefault(); save()">
          <div hlmField>
            <label hlmFieldLabel for="room-name">Name</label>
            <input
              hlmInput
              id="room-name"
              placeholder="e.g. Boardroom"
              [formField]="roomForm.name"
            />
            @if (roomForm.name().touched()) {
              @for (err of roomForm.name().errors(); track err.kind) {
                <hlm-field-error forceShow>{{ err.message }}</hlm-field-error>
              }
            }
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div hlmField>
              <label hlmFieldLabel for="room-capacity">Seats</label>
              <input hlmInput id="room-capacity" type="number" [formField]="roomForm.capacity" />
            </div>
            <div hlmField>
              <label hlmFieldLabel for="room-floor">Location</label>
              <input
                hlmInput
                id="room-floor"
                placeholder="e.g. 2nd floor"
                [formField]="roomForm.floor"
              />
            </div>
          </div>
          @for (err of roomForm.capacity().errors(); track err.kind) {
            <hlm-field-error forceShow>{{ err.message }}</hlm-field-error>
          }
          <fieldset class="flex flex-col gap-2">
            <legend class="mb-2 text-sm font-medium">Equipment</legend>
            @for (amenity of amenities; track amenity) {
              <label class="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  class="accent-primary size-4"
                  [checked]="model().amenities.includes(amenity)"
                  (change)="toggleAmenity(amenity)"
                />
                {{ amenityLabels[amenity] }}
              </label>
            }
          </fieldset>
          @if (error()) {
            <p class="text-destructive text-sm" role="alert">{{ error() }}</p>
          }

          <hlm-dialog-footer>
            <button hlmBtn variant="outline" type="button" [disabled]="saving()" (click)="close()">
              Cancel
            </button>
            <button hlmBtn type="submit" [disabled]="roomForm().invalid() || saving()">
              @if (saving()) {
                <hlm-spinner class="size-4" />
              } @else {
                {{ submitLabel() }}
              }
            </button>
          </hlm-dialog-footer>
        </form>
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class RoomFormDialog {
  readonly heading = input('Room');
  readonly submitLabel = input('Save');
  readonly saveHandler = input.required<(room: CreateRoomInput) => Promise<void>>();

  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  protected readonly amenities = ROOM_AMENITIES;
  protected readonly amenityLabels = ROOM_AMENITY_LABELS;

  protected readonly model = signal<RoomFormModel>(EMPTY_ROOM);
  protected readonly roomForm = form(this.model, (path) => {
    required(path.name, { message: 'A name is required' });
    // The name is saved trimmed, so spaces alone don't count.
    validate(path.name, ({ value }) =>
      value() && !value().trim() ? { kind: 'blank', message: 'A name is required' } : null,
    );
    // The rules cap both at 80 characters; maxLength also sets the inputs' maxlength.
    maxLength(path.name, 80);
    maxLength(path.floor, 80);
    required(path.capacity, { message: 'Enter how many people the room seats' });
    min(path.capacity, 1, { message: 'A room seats at least 1 person' });
    max(path.capacity, 1000, { message: 'A room seats at most 1000 people' });
  });
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  /**
   * Counts openings. The dialog can be closed and reopened while a save is
   * still running, and that save must not close or show its error in the new one.
   */
  private session = 0;

  open(initial?: CreateRoomInput): void {
    this.model.set(initial ? { ...initial, floor: initial.floor ?? '' } : EMPTY_ROOM);
    this.error.set(null);
    this.saving.set(false);
    this.session += 1;
    this.dialog().open();
  }

  close(): void {
    this.dialog().close(undefined);
  }

  protected toggleAmenity(amenity: RoomAmenity): void {
    this.model.update((room) => ({
      ...room,
      amenities: room.amenities.includes(amenity)
        ? room.amenities.filter((existing) => existing !== amenity)
        : ROOM_AMENITIES.filter((known) => known === amenity || room.amenities.includes(known)),
    }));
  }

  protected async save(): Promise<void> {
    await submit(this.roomForm, async () => {
      const session = this.session;
      const current = () => session === this.session;
      this.error.set(null);
      this.saving.set(true);
      try {
        const { name, capacity, floor, amenities } = this.model();
        await this.saveHandler()({
          name: name.trim(),
          capacity: Math.round(capacity),
          floor: floor.trim() || null,
          amenities,
        });
        if (current()) this.dialog().close(undefined);
      } catch (err) {
        console.error('Room save failed:', err);
        if (current()) this.error.set('Something went wrong. Please try again.');
      } finally {
        if (current()) this.saving.set(false);
      }
    });
  }
}
