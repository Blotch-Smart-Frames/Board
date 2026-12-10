import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, input, signal, viewChild } from '@angular/core';
import {
  FormField,
  applyWhenValue,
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
  DEFAULT_ROOM_CHECK_IN,
  DEFAULT_ROOM_PRIVACY,
  DEFAULT_ROOM_WALK_UP,
  MAX_ROOM_CUSTOM_FACILITIES,
  ROOM_AMENITIES,
  ROOM_PRIVACY_OPTIONS,
  WALK_UP_MINUTES,
  facilityOptions,
  type OfficeFacilities,
  type RoomAmenity,
  type RoomPrivacy,
  type RoomSettingsInput,
  type WalkUpMinutes,
} from '../../../shared/types/board';

type RoomFormModel = Omit<RoomSettingsInput, 'floor'> & { floor: string };

const isBuiltIn = (key: string): key is RoomAmenity =>
  (ROOM_AMENITIES as readonly string[]).includes(key);

const EMPTY_ROOM: RoomFormModel = {
  name: '',
  capacity: 4,
  floor: '',
  amenities: [],
  customFacilities: [],
  privacy: DEFAULT_ROOM_PRIVACY,
  checkIn: DEFAULT_ROOM_CHECK_IN,
  walkUp: DEFAULT_ROOM_WALK_UP,
};

/**
 * A whole number of minutes the rules accept, or `fallback`. Check-in's
 * minutes are only validated while check-in is on, but are saved either way.
 * An emptied number field gives null, which would otherwise round to 0.
 */
function minutesWithin(value: number | null, low: number, high: number, fallback: number): number {
  if (value === null) return fallback;
  const minutes = Math.round(value);
  return minutes >= low && minutes <= high ? minutes : fallback;
}

/**
 * Create or edit a room: its details, and how its door behaves (what door
 * displays show, check-in, booking at the door). Opened with `open()`; runs
 * the parent's `saveHandler`, closing on success and showing an error on failure.
 */
@Component({
  selector: 'app-room-form-dialog',
  imports: [
    HlmDialogImports,
    HlmButton,
    HlmFieldImports,
    HlmInput,
    HlmSpinner,
    FormField,
    NgTemplateOutlet,
  ],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="max-h-[90dvh] overflow-y-auto sm:max-w-md">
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
          <fieldset>
            <legend class="mb-2 text-sm font-medium">Facilities</legend>
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              @for (option of builtInOptions; track option.key) {
                <ng-container
                  [ngTemplateOutlet]="facilityBox"
                  [ngTemplateOutletContext]="{ $implicit: option }"
                />
              }
            </div>
            @if (customOptions().length > 0) {
              <p class="text-muted-foreground mt-3 mb-2 text-xs font-medium">This office's own</p>
              <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
                @for (option of customOptions(); track option.key) {
                  <ng-container
                    [ngTemplateOutlet]="facilityBox"
                    [ngTemplateOutletContext]="{ $implicit: option }"
                  />
                }
              </div>
            } @else {
              <p class="text-muted-foreground mt-2 text-xs">
                Add the office's own, like a Zoom Room, from its Facilities.
              </p>
            }
            <ng-template #facilityBox let-option>
              <label class="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  class="accent-primary size-4"
                  [checked]="has(option.key)"
                  [disabled]="!has(option.key) && atCustomLimit(option.key)"
                  (change)="toggleFacility(option.key)"
                />
                {{ option.label }}
              </label>
            </ng-template>
          </fieldset>
          <fieldset class="flex flex-col gap-2">
            <legend class="mb-2 text-sm font-medium">
              Door displays and the room's QR code show
            </legend>
            @for (option of privacyOptions; track option.value) {
              <label class="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="room-privacy"
                  class="accent-primary size-4"
                  [value]="option.value"
                  [checked]="model().privacy === option.value"
                  (change)="setPrivacy(option.value)"
                />
                {{ option.label }}
              </label>
            }
          </fieldset>
          <fieldset class="flex flex-col gap-3">
            <legend class="mb-2 text-sm font-medium">Check-in</legend>
            <label class="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                class="accent-primary size-4"
                [formField]="roomForm.checkIn.required"
              />
              Give the room back if nobody checks in
            </label>
            @if (model().checkIn.required) {
              <div class="grid grid-cols-2 gap-3">
                <div hlmField>
                  <label hlmFieldLabel for="room-release">Release after (minutes)</label>
                  <input
                    hlmInput
                    id="room-release"
                    type="number"
                    [formField]="roomForm.checkIn.releaseAfterMinutes"
                  />
                </div>
                <div hlmField>
                  <label hlmFieldLabel for="room-check-in-opens">Opens before (minutes)</label>
                  <input
                    hlmInput
                    id="room-check-in-opens"
                    type="number"
                    [formField]="roomForm.checkIn.opensMinutesBefore"
                  />
                </div>
              </div>
              @for (err of roomForm.checkIn.releaseAfterMinutes().errors(); track err.kind) {
                <hlm-field-error forceShow>{{ err.message }}</hlm-field-error>
              }
              @for (err of roomForm.checkIn.opensMinutesBefore().errors(); track err.kind) {
                <hlm-field-error forceShow>{{ err.message }}</hlm-field-error>
              }
            }
          </fieldset>
          <fieldset class="flex flex-col gap-3">
            <legend class="mb-2 text-sm font-medium">Booking at the door</legend>
            <label class="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                class="accent-primary size-4"
                [formField]="roomForm.walkUp.enabled"
              />
              Let people book from the room's QR code
            </label>
            @if (model().walkUp.enabled) {
              <label class="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  class="accent-primary size-4"
                  [formField]="roomForm.walkUp.anonymous"
                />
                Without signing in to Board
              </label>
              <div hlmField>
                <label hlmFieldLabel for="room-walk-up-max">Longest booking</label>
                <select hlmInput id="room-walk-up-max" (change)="setWalkUpMax($event)">
                  @for (minutes of walkUpMinutes; track minutes) {
                    <option [value]="minutes" [selected]="model().walkUp.maxMinutes === minutes">
                      {{ minutes }} minutes
                    </option>
                  }
                </select>
              </div>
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
  readonly saveHandler = input.required<(room: RoomSettingsInput) => Promise<void>>();
  /** The office's own facilities, offered after the built-in ones. */
  readonly facilities = input<OfficeFacilities>({});

  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  protected readonly builtInOptions = facilityOptions();
  /** The office's own facilities, listed apart from the built-in ones. */
  protected readonly customOptions = computed(() =>
    facilityOptions(this.facilities()).slice(ROOM_AMENITIES.length),
  );
  protected readonly privacyOptions = ROOM_PRIVACY_OPTIONS;
  protected readonly walkUpMinutes = WALK_UP_MINUTES;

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
    applyWhenValue(
      path.checkIn,
      (checkIn) => checkIn.required,
      (checkIn) => {
        required(checkIn.releaseAfterMinutes, { message: 'Enter when to give the room back' });
        min(checkIn.releaseAfterMinutes, 1, { message: 'Release after at least 1 minute' });
        max(checkIn.releaseAfterMinutes, 60, { message: 'Release after at most 60 minutes' });
        required(checkIn.opensMinutesBefore, { message: 'Enter when check-in opens' });
        min(checkIn.opensMinutesBefore, 0, { message: "Check-in can't open after the start" });
        max(checkIn.opensMinutesBefore, 60, {
          message: 'Check-in opens at most 60 minutes before',
        });
      },
    );
  });
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  /**
   * Counts openings. The dialog can be closed and reopened while a save is
   * still running, and that save must not close or show its error in the new one.
   */
  private session = 0;

  open(initial?: RoomSettingsInput): void {
    this.model.set(initial ? { ...initial, floor: initial.floor ?? '' } : EMPTY_ROOM);
    this.error.set(null);
    this.saving.set(false);
    this.session += 1;
    this.dialog().open();
  }

  close(): void {
    this.dialog().close(undefined);
  }

  protected has(key: string): boolean {
    const room = this.model();
    return isBuiltIn(key) ? room.amenities.includes(key) : room.customFacilities.includes(key);
  }

  /**
   * Whether the room already has as many of the office's own facilities as
   * the rules allow. Only ones the office still has count: any removed while
   * the form is open are left out when it's saved.
   */
  protected atCustomLimit(key: string): boolean {
    if (isBuiltIn(key)) return false;
    const facilities = this.facilities();
    const kept = this.model().customFacilities.filter((id) => id in facilities);
    return kept.length >= MAX_ROOM_CUSTOM_FACILITIES;
  }

  protected toggleFacility(key: string): void {
    this.model.update((room) => {
      if (!isBuiltIn(key)) {
        const customFacilities = room.customFacilities.includes(key)
          ? room.customFacilities.filter((existing) => existing !== key)
          : [...room.customFacilities, key];
        return { ...room, customFacilities };
      }
      const amenities = room.amenities.includes(key)
        ? room.amenities.filter((existing) => existing !== key)
        : ROOM_AMENITIES.filter((known) => known === key || room.amenities.includes(known));
      return { ...room, amenities };
    });
  }

  protected setPrivacy(privacy: RoomPrivacy): void {
    this.model.update((room) => ({ ...room, privacy }));
  }

  protected setWalkUpMax(event: Event): void {
    const maxMinutes = Number((event.target as HTMLSelectElement).value) as WalkUpMinutes;
    this.model.update((room) => ({ ...room, walkUp: { ...room.walkUp, maxMinutes } }));
  }

  protected async save(): Promise<void> {
    await submit(this.roomForm, async () => {
      const session = this.session;
      const current = () => session === this.session;
      this.error.set(null);
      this.saving.set(true);
      try {
        const { name, capacity, floor, amenities, customFacilities, privacy, checkIn, walkUp } =
          this.model();
        const facilities = this.facilities();
        await this.saveHandler()({
          name: name.trim(),
          capacity: Math.round(capacity),
          floor: floor.trim() || null,
          amenities,
          // Leave out any the office removed while the room had them.
          customFacilities: customFacilities.filter((id) => id in facilities),
          privacy,
          checkIn: {
            required: checkIn.required,
            releaseAfterMinutes: minutesWithin(
              checkIn.releaseAfterMinutes,
              1,
              60,
              DEFAULT_ROOM_CHECK_IN.releaseAfterMinutes,
            ),
            opensMinutesBefore: minutesWithin(
              checkIn.opensMinutesBefore,
              0,
              60,
              DEFAULT_ROOM_CHECK_IN.opensMinutesBefore,
            ),
          },
          walkUp,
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
