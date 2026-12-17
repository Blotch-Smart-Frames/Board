import { Component, computed, input, signal, viewChild } from '@angular/core';
import { FormField, form, maxLength, required, submit, validate } from '@angular/forms/signals';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCheckbox } from '@spartan-ng/helm/checkbox';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmLabel } from '@spartan-ng/helm/label';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { DialogBody } from '../../../shared/components/dialog-body/dialog-body';
import {
  MAX_ROLE_NAME_LENGTH,
  ORG_PERMISSION_GROUPS,
  ORG_PERMISSION_INFO,
  type OrganizationRole,
  type OrgPermission,
  type RoleInput,
} from '../../../shared/types/board';

/**
 * Makes a custom role, or changes one: its name, and which permissions it
 * holds. A permission the person doesn't hold themselves can't be given.
 */
@Component({
  selector: 'app-role-editor-dialog',
  imports: [
    DialogBody,
    FormField,
    HlmButton,
    HlmCheckbox,
    HlmDialogImports,
    HlmFieldImports,
    HlmInput,
    HlmLabel,
    HlmSpinner,
  ],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="sm:max-w-lg">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>{{ editing() ? 'Edit role' : 'New role' }}</h3>
          <p hlmDialogDescription>
            Choose what people with this role can do. You can only give permissions you have.
          </p>
        </hlm-dialog-header>

        <form
          appDialogBody
          class="flex flex-col gap-5 py-2"
          (submit)="$event.preventDefault(); save()"
        >
          <div hlmField>
            <label hlmLabel for="role-name">Name</label>
            <input
              hlmInput
              id="role-name"
              class="w-full"
              autocomplete="off"
              [formField]="roleForm.name"
            />
            @for (err of roleForm.name().errors(); track err.kind) {
              @if (roleForm.name().touched() || err.kind === 'taken') {
                <hlm-field-error forceShow>{{ err.message }}</hlm-field-error>
              }
            }
          </div>

          @for (group of groups; track group.label) {
            <fieldset class="flex flex-col gap-2">
              <legend class="text-muted-foreground mb-1 text-xs font-medium">
                {{ group.label }}
              </legend>
              @for (permission of group.permissions; track permission) {
                <!-- Only the title is a label: Spartan names a checkbox after all the text of a
                     label around it, where this one is named after the permission and described
                     by the rest. -->
                <div class="flex items-start gap-2 text-sm leading-snug">
                  <hlm-checkbox
                    class="mt-0.5"
                    [inputId]="'role-permission-box-' + permission"
                    [aria-describedby]="'role-permission-' + permission"
                    [checked]="chosen().has(permission)"
                    [disabled]="!grantable().has(permission)"
                    (checkedChange)="toggle(permission)"
                  />
                  <div class="flex flex-col">
                    <label class="font-medium" [for]="'role-permission-box-' + permission">
                      {{ info[permission].label }}
                    </label>
                    <span
                      class="text-muted-foreground text-xs"
                      [id]="'role-permission-' + permission"
                    >
                      {{ info[permission].description }}
                      @if (!grantable().has(permission)) {
                        You don't have this permission.
                      }
                    </span>
                  </div>
                </div>
              }
            </fieldset>
          }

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
            [disabled]="roleForm().invalid() || saving()"
            (click)="save()"
          >
            @if (saving()) {
              <hlm-spinner class="size-4" />
            } @else {
              {{ editing() ? 'Save' : 'Create role' }}
            }
          </button>
        </hlm-dialog-footer>
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class RoleEditorDialog {
  /** The permissions the person holds, which are all they can give. */
  readonly grantable = input.required<ReadonlySet<OrgPermission>>();
  /** Names other roles have, which this one can't take. */
  readonly takenNames = input<readonly string[]>([]);
  readonly saveHandler =
    input.required<(input: RoleInput, role: OrganizationRole | null) => Promise<void>>();

  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  protected readonly groups = ORG_PERMISSION_GROUPS;
  protected readonly info = ORG_PERMISSION_INFO;

  /** The role being changed, or null for a new one. */
  protected readonly editing = signal<OrganizationRole | null>(null);
  protected readonly model = signal({ name: '' });
  protected readonly chosen = signal<ReadonlySet<OrgPermission>>(new Set());
  /** Names this role can't take: every other role's, in lower case. */
  private readonly taken = computed(() => {
    const own = this.editing()?.name.trim().toLowerCase();
    return new Set(
      this.takenNames()
        .map((name) => name.trim().toLowerCase())
        .filter((name) => name !== own),
    );
  });
  protected readonly roleForm = form(this.model, (path) => {
    required(path.name, { message: 'A name is required' });
    maxLength(path.name, MAX_ROLE_NAME_LENGTH, {
      message: `Keep it to ${MAX_ROLE_NAME_LENGTH} characters`,
    });
    validate(path.name, ({ value }) =>
      this.taken().has(value().trim().toLowerCase())
        ? { kind: 'taken', message: 'Another role has this name' }
        : undefined,
    );
  });
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  open(role: OrganizationRole | null = null): void {
    this.editing.set(role);
    this.model.set({ name: role?.name ?? '' });
    this.roleForm().reset();
    this.chosen.set(new Set(role?.permissions ?? []));
    this.error.set(null);
    this.saving.set(false);
    this.dialog().open();
  }

  close(): void {
    this.dialog().close(undefined);
  }

  protected toggle(permission: OrgPermission): void {
    this.chosen.update((chosen) => {
      const next = new Set(chosen);
      if (!next.delete(permission)) next.add(permission);
      return next;
    });
  }

  protected async save(): Promise<void> {
    await submit(this.roleForm, async () => {
      const name = this.model().name.trim();
      if (!name) {
        this.error.set('A name is required.');
        return;
      }
      this.error.set(null);
      this.saving.set(true);
      try {
        // In the order the permissions are listed, so a role reads the same however it was ticked.
        const permissions = this.groups
          .flatMap((group) => group.permissions)
          .filter((permission) => this.chosen().has(permission));
        await this.saveHandler()({ name, permissions }, this.editing());
        this.dialog().close(undefined);
      } catch (err) {
        console.error('Role save failed:', err);
        this.error.set('Something went wrong. Please try again.');
      } finally {
        this.saving.set(false);
      }
    });
  }
}
