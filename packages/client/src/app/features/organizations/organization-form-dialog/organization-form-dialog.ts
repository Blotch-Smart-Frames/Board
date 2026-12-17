import { Component, input, signal, viewChild } from '@angular/core';
import { FormField, form, maxLength, required, submit } from '@angular/forms/signals';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmLabel } from '@spartan-ng/helm/label';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { DialogBody } from '../../../shared/components/dialog-body/dialog-body';
import { OrgColorPicker } from '../../../shared/components/org-color-picker/org-color-picker';
import { OrgMark } from '../../../shared/components/org-mark/org-mark';
import {
  DEFAULT_ORG_COLOR,
  MAX_ORG_NAME_LENGTH,
  type CreateOrganizationInput,
} from '../../../shared/types/board';

/**
 * Names an organization and picks its color: a new one, or one being
 * renamed. Opened with `open()`; runs the `saveHandler` it's given and closes
 * once that succeeds.
 */
@Component({
  selector: 'app-organization-form-dialog',
  imports: [
    HlmDialogImports,
    HlmButton,
    HlmInput,
    HlmLabel,
    HlmSpinner,
    FormField,
    DialogBody,
    OrgColorPicker,
    OrgMark,
  ],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="sm:max-w-sm">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>{{ heading() }}</h3>
          @if (description()) {
            <p hlmDialogDescription>{{ description() }}</p>
          }
        </hlm-dialog-header>

        <form
          appDialogBody
          class="flex flex-col gap-4 py-2"
          (submit)="$event.preventDefault(); save()"
        >
          <div class="flex items-center gap-3">
            <app-org-mark [name]="model().name || '?'" [color]="model().color" size="lg" />
            <div class="flex min-w-0 flex-1 flex-col gap-1.5">
              <label hlmLabel for="organization-name">Name</label>
              <input
                hlmInput
                id="organization-name"
                class="w-full"
                autocomplete="organization"
                [formField]="orgForm.name"
                (keydown.escape)="close()"
              />
            </div>
          </div>

          <div class="flex flex-col gap-1.5">
            <span hlmLabel id="organization-color">Color</span>
            <app-org-color-picker
              labelledBy="organization-color"
              [value]="model().color"
              (valueChange)="pickColor($event)"
            />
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
            [disabled]="orgForm().invalid() || saving()"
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
export class OrganizationFormDialog {
  readonly heading = input('New organization');
  readonly description = input<string | null>(
    'Its boards, meeting rooms and people are kept apart from your other organizations.',
  );
  readonly submitLabel = input('Create');
  readonly saveHandler = input.required<(org: CreateOrganizationInput) => Promise<void>>();

  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  protected readonly model = signal<CreateOrganizationInput>({
    name: '',
    color: DEFAULT_ORG_COLOR,
  });
  protected readonly orgForm = form(this.model, (path) => {
    required(path.name, { message: 'A name is required' });
    maxLength(path.name, MAX_ORG_NAME_LENGTH);
  });
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  open(initial: CreateOrganizationInput = { name: '', color: DEFAULT_ORG_COLOR }): void {
    this.model.set({ ...initial });
    this.error.set(null);
    this.saving.set(false);
    this.dialog().open();
  }

  close(): void {
    this.dialog().close(undefined);
  }

  protected pickColor(color: string): void {
    this.model.update((model) => ({ ...model, color }));
  }

  protected async save(): Promise<void> {
    await submit(this.orgForm, async () => {
      const name = this.model().name.trim();
      if (!name) {
        this.error.set('A name is required.');
        return;
      }
      this.error.set(null);
      this.saving.set(true);
      try {
        await this.saveHandler()({ name, color: this.model().color });
        this.dialog().close(undefined);
      } catch (err) {
        console.error('Organization save failed:', err);
        this.error.set('Something went wrong. Please try again.');
      } finally {
        this.saving.set(false);
      }
    });
  }
}
