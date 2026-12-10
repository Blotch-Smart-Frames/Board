import { Component, computed, input, signal, viewChild } from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucidePlus, lucideTrash2 } from '@ng-icons/lucide';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import {
  MAX_FACILITY_LABEL_LENGTH,
  MAX_OFFICE_FACILITIES,
  ROOM_AMENITIES,
  ROOM_AMENITY_LABELS,
  type OfficeFacilities,
  type OfficeFacilityChanges,
} from '../../../shared/types/board';
import { DialogBody } from '../../../shared/components/dialog-body/dialog-body';

/** One of the office's own facilities as it's being edited. */
type FacilityRow = {
  id: string;
  label: string;
  /** Its name when the dialog opened, or when it was added: rows are named by it while renamed. */
  saved: string;
};

const BUILT_IN_LABELS = ROOM_AMENITIES.map((amenity) => ROOM_AMENITY_LABELS[amenity]);

/** A new facility's id. The `f-` prefix keeps it clear of the built-in ones. */
function newFacilityId(): string {
  return `f-${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * The office's own facilities, beyond the built-in ones: adding, renaming
 * and removing them, saved together as the changes made since it opened, so
 * a facility someone else adds meanwhile isn't lost. For admins and room
 * managers. Opened with `open()`; runs the parent's `saveHandler`, closing on
 * success and showing an error on failure.
 */
@Component({
  selector: 'app-office-facilities-dialog',
  imports: [
    HlmBadge,
    HlmButton,
    HlmDialogImports,
    HlmFieldImports,
    HlmInput,
    HlmSpinner,
    NgIcon,
    DialogBody,
  ],
  providers: [provideIcons({ lucidePlus, lucideTrash2 })],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="sm:max-w-md">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>Facilities</h3>
          <p hlmDialogDescription>
            Add what this office's rooms have beyond the usual, like a Zoom Room. Rooms can then
            list them, and people can find the rooms that have them.
          </p>
        </hlm-dialog-header>

        <form class="flex min-h-0 flex-col gap-4" (submit)="$event.preventDefault(); save()">
          <div appDialogBody class="flex flex-col gap-4 py-2">
            <section class="flex flex-col gap-2" aria-labelledby="built-in-facilities-heading">
              <h4 id="built-in-facilities-heading" class="text-sm font-medium">Built in</h4>
              <ul class="flex flex-wrap gap-1">
                @for (label of builtInLabels; track label) {
                  <li hlmBadge variant="outline">{{ label }}</li>
                }
              </ul>
            </section>

            <section class="flex flex-col gap-2" aria-labelledby="own-facilities-heading">
              <h4 id="own-facilities-heading" class="text-sm font-medium">This office's own</h4>
              @if (rows().length === 0) {
                <p class="text-muted-foreground text-sm">None yet.</p>
              } @else {
                <ul class="flex flex-col gap-2" aria-labelledby="own-facilities-heading">
                  @for (row of rows(); track row.id) {
                    <li class="flex items-center gap-2">
                      <input
                        hlmInput
                        class="flex-1"
                        [attr.maxlength]="maxLabelLength"
                        [value]="row.label"
                        [attr.aria-label]="'Name for ' + row.saved"
                        (input)="rename(row.id, $event)"
                      />
                      <button
                        hlmBtn
                        variant="ghost"
                        size="icon"
                        type="button"
                        [attr.aria-label]="'Remove ' + row.saved"
                        (click)="remove(row.id)"
                      >
                        <ng-icon name="lucideTrash2" />
                      </button>
                    </li>
                  }
                </ul>
              }
              @if (rows().length < maxFacilities) {
                <div class="flex items-center gap-2">
                  <input
                    #newFacility
                    hlmInput
                    class="flex-1"
                    placeholder="e.g. Zoom Room"
                    aria-label="New facility"
                    [attr.maxlength]="maxLabelLength"
                    (keydown.enter)="$event.preventDefault(); add(newFacility)"
                  />
                  <button hlmBtn variant="outline" type="button" (click)="add(newFacility)">
                    <ng-icon name="lucidePlus" class="mr-2" />
                    Add
                  </button>
                </div>
              } @else {
                <p class="text-muted-foreground text-sm">
                  An office can have up to {{ maxFacilities }} of its own.
                </p>
              }
              @if (removedCount() > 0) {
                <p class="text-muted-foreground text-xs">
                  Removing a facility takes it off every room that has it.
                </p>
              }
            </section>

            @if (error(); as message) {
              <p class="text-destructive text-sm" role="alert">{{ message }}</p>
            }
          </div>

          <hlm-dialog-footer>
            <button hlmBtn variant="outline" type="button" [disabled]="saving()" (click)="close()">
              Cancel
            </button>
            <button hlmBtn type="submit" [disabled]="saving()">
              @if (saving()) {
                <hlm-spinner class="size-4" />
              } @else {
                Save
              }
            </button>
          </hlm-dialog-footer>
        </form>
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class OfficeFacilitiesDialog {
  /** The office's own facilities as saved, kept live. */
  readonly facilities = input<OfficeFacilities>({});
  readonly saveHandler = input.required<(changes: OfficeFacilityChanges) => Promise<void>>();

  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  protected readonly builtInLabels = BUILT_IN_LABELS;
  protected readonly maxFacilities = MAX_OFFICE_FACILITIES;
  protected readonly maxLabelLength = MAX_FACILITY_LABEL_LENGTH;

  protected readonly rows = signal<FacilityRow[]>([]);
  /** The facilities as they were when the dialog opened: what the edit is made against. */
  private readonly baseline = signal<OfficeFacilities>({});
  /** The ids of the facilities the dialog opened with that are no longer listed. */
  private readonly removedIds = computed(() =>
    Object.keys(this.baseline()).filter((id) => !this.rows().some((row) => row.id === id)),
  );
  protected readonly removedCount = computed(() => this.removedIds().length);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  /** Counts openings, so a save still running from an earlier one leaves this one alone. */
  private session = 0;

  open(): void {
    this.baseline.set(this.facilities());
    this.rows.set(
      Object.entries(this.baseline())
        .map(([id, label]) => ({ id, label, saved: label }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    );
    this.error.set(null);
    this.saving.set(false);
    this.session += 1;
    this.dialog().open();
  }

  close(): void {
    this.dialog().close(undefined);
  }

  protected add(field: HTMLInputElement): void {
    const label = field.value.trim();
    if (!label) return;
    const clash = this.clashWith(label);
    if (clash) {
      this.error.set(`There's already a facility called ${clash}.`);
      return;
    }
    this.error.set(null);
    this.rows.update((rows) => [...rows, { id: newFacilityId(), label, saved: label }]);
    field.value = '';
  }

  protected rename(id: string, event: Event): void {
    const label = (event.target as HTMLInputElement).value;
    this.rows.update((rows) => rows.map((row) => (row.id === id ? { ...row, label } : row)));
  }

  protected remove(id: string): void {
    this.rows.update((rows) => rows.filter((row) => row.id !== id));
  }

  protected async save(): Promise<void> {
    const rows = this.rows().map((row) => ({ ...row, label: row.label.trim() }));
    const problem = this.problemWith(rows);
    if (problem) {
      this.error.set(problem);
      return;
    }
    const baseline = this.baseline();
    const changes: OfficeFacilityChanges = {
      set: Object.fromEntries(
        rows.filter(({ id, label }) => baseline[id] !== label).map(({ id, label }) => [id, label]),
      ),
      removed: this.removedIds(),
    };
    const session = this.session;
    const current = () => session === this.session;
    this.error.set(null);
    this.saving.set(true);
    try {
      await this.saveHandler()(changes);
      if (current()) this.dialog().close(undefined);
    } catch (err) {
      console.error('Saving facilities failed:', err);
      if (current()) this.error.set('Something went wrong. Please try again.');
    } finally {
      if (current()) this.saving.set(false);
    }
  }

  /** The existing facility a new one's name would repeat, ignoring case, if any. */
  private clashWith(label: string, rows = this.rows()): string | undefined {
    const wanted = label.toLowerCase();
    return [...BUILT_IN_LABELS, ...rows.map((row) => row.label.trim())].find(
      (existing) => existing.toLowerCase() === wanted,
    );
  }

  private problemWith(rows: FacilityRow[]): string | null {
    if (rows.some((row) => !row.label)) return 'Give every facility a name.';
    for (const [index, row] of rows.entries()) {
      const clash = this.clashWith(row.label, rows.slice(0, index));
      if (clash) return `There's already a facility called ${clash}.`;
    }
    return null;
  }
}
