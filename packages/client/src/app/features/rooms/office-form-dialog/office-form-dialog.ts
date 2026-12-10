import { Component, computed, input, signal, viewChild } from '@angular/core';
import { FormField, form, maxLength, required, submit, validate } from '@angular/forms/signals';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import type { CreateOfficeInput } from '../../../shared/types/board';
import { browserTimeZone, timeZoneOptions } from '../data/time-zones';
import { DialogBody } from '../../../shared/components/dialog-body/dialog-body';

/**
 * Create or edit an office's name and time zone. Opened with `open()`; runs
 * the parent's `saveHandler`, closing on success and showing an error on failure.
 */
@Component({
  selector: 'app-office-form-dialog',
  imports: [
    HlmDialogImports,
    HlmButton,
    HlmFieldImports,
    HlmInput,
    HlmSelectImports,
    HlmSpinner,
    FormField,
    DialogBody,
  ],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="sm:max-w-sm">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>{{ heading() }}</h3>
        </hlm-dialog-header>

        <form
          appDialogBody
          class="flex flex-col gap-4 py-2"
          (submit)="$event.preventDefault(); save()"
        >
          <div hlmField>
            <label hlmFieldLabel for="office-name">Name</label>
            <input
              hlmInput
              id="office-name"
              placeholder="e.g. London office"
              [formField]="officeForm.name"
            />
            @if (officeForm.name().touched()) {
              @for (err of officeForm.name().errors(); track err.kind) {
                <hlm-field-error forceShow>{{ err.message }}</hlm-field-error>
              }
            }
          </div>
          <div hlmField>
            <label hlmFieldLabel for="office-time-zone">Time zone</label>
            <hlm-select [formField]="officeForm.timeZone">
              <hlm-select-trigger buttonId="office-time-zone" class="w-full">
                <hlm-select-value />
              </hlm-select-trigger>
              <hlm-select-content *hlmSelectPortal>
                @for (zone of timeZones(); track zone) {
                  <hlm-select-item [value]="zone">{{ zone }}</hlm-select-item>
                }
              </hlm-select-content>
            </hlm-select>
            <p hlmFieldDescription>Room schedules are shown in this time zone.</p>
          </div>
          @if (error()) {
            <p class="text-destructive text-sm" role="alert">{{ error() }}</p>
          }
        </form>

        <hlm-dialog-footer>
          <button hlmBtn variant="outline" type="button" [disabled]="saving()" (click)="close()">
            Cancel
          </button>
          <button
            hlmBtn
            type="button"
            [disabled]="officeForm().invalid() || saving()"
            (click)="save()"
          >
            @if (saving()) {
              <hlm-spinner class="size-4" />
            } @else {
              {{ submitLabel() }}
            }
          </button>
        </hlm-dialog-footer>
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class OfficeFormDialog {
  readonly heading = input('Office');
  readonly submitLabel = input('Save');
  readonly saveHandler = input.required<(office: CreateOfficeInput) => Promise<void>>();

  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  protected readonly model = signal<CreateOfficeInput>({ name: '', timeZone: browserTimeZone() });
  protected readonly officeForm = form(this.model, (path) => {
    required(path.name, { message: 'A name is required' });
    // The rules cap it at 80 characters; maxLength also sets the input's maxlength.
    maxLength(path.name, 80);
    // The name is saved trimmed, so spaces alone don't count.
    validate(path.name, ({ value }) =>
      value() && !value().trim() ? { kind: 'blank', message: 'A name is required' } : null,
    );
  });
  protected readonly timeZones = computed(() => timeZoneOptions(this.model().timeZone));
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  /**
   * Counts openings. The dialog can be closed and reopened while a save is
   * still running, and that save must not close or show its error in the new one.
   */
  private session = 0;

  open(initial?: CreateOfficeInput): void {
    this.model.set(initial ?? { name: '', timeZone: browserTimeZone() });
    this.error.set(null);
    this.saving.set(false);
    this.session += 1;
    this.dialog().open();
  }

  close(): void {
    this.dialog().close(undefined);
  }

  protected async save(): Promise<void> {
    await submit(this.officeForm, async () => {
      const session = this.session;
      const current = () => session === this.session;
      this.error.set(null);
      this.saving.set(true);
      try {
        const { name, timeZone } = this.model();
        await this.saveHandler()({ name: name.trim(), timeZone });
        if (current()) this.dialog().close(undefined);
      } catch (err) {
        console.error('Office save failed:', err);
        if (current()) this.error.set('Something went wrong. Please try again.');
      } finally {
        if (current()) this.saving.set(false);
      }
    });
  }
}
