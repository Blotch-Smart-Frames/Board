import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { FormField, form, maxLength, readonly, required, submit } from '@angular/forms/signals';
import { Router } from '@angular/router';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideLogOut, lucideTrash2, lucideUserCheck } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmLabel } from '@spartan-ng/helm/label';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { OrganizationStore } from '../../../core/organization/organization.store';
import { OrganizationService } from '../../../core/services/organization.service';
import { HoldToConfirm } from '../../../shared/components/hold-to-confirm/hold-to-confirm';
import { OrgColorPicker } from '../../../shared/components/org-color-picker/org-color-picker';
import {
  MAX_ORG_NAME_LENGTH,
  type CreateOrganizationInput,
  type Organization,
} from '../../../shared/types/board';

/**
 * An organization's name and color, and the things only its owner, or only
 * everyone else, can do with it: hand it over, delete it, or leave it.
 */
@Component({
  selector: 'app-organization-general',
  imports: [
    FormField,
    HlmButton,
    HlmCardImports,
    HlmInput,
    HlmLabel,
    HlmSelectImports,
    HlmSpinner,
    HoldToConfirm,
    NgIcon,
    OrgColorPicker,
  ],
  providers: [provideIcons({ lucideLogOut, lucideTrash2, lucideUserCheck })],
  template: `
    @if (store.currentOrg(); as org) {
      <div class="flex flex-col gap-6">
        <section hlmCard aria-labelledby="org-details-title">
          <div hlmCardHeader>
            <h2 hlmCardTitle id="org-details-title">Name and color</h2>
            <p hlmCardDescription>
              @if (canEdit()) {
                Everyone in the organization sees them, in the account menu and as they switch to
                it.
              } @else {
                Only people whose role lets them edit the organization can change these.
              }
            </p>
          </div>
          <form
            hlmCardContent
            class="flex flex-col gap-4"
            (submit)="$event.preventDefault(); save(org)"
          >
            <div class="flex flex-col gap-1.5">
              <label hlmLabel for="organization-settings-name">Name</label>
              <input
                hlmInput
                id="organization-settings-name"
                class="w-full max-w-sm"
                autocomplete="organization"
                [formField]="detailsForm.name"
              />
            </div>
            <div class="flex flex-col gap-1.5">
              <span hlmLabel id="organization-settings-color">Color</span>
              <app-org-color-picker
                labelledBy="organization-settings-color"
                [value]="details().color"
                [disabled]="!canEdit()"
                (valueChange)="pickColor($event)"
              />
            </div>
            @if (canEdit()) {
              <div>
                <button
                  hlmBtn
                  type="submit"
                  [disabled]="!changed(org) || detailsForm().invalid() || saving()"
                >
                  @if (saving()) {
                    <hlm-spinner class="size-4" />
                  } @else {
                    Save
                  }
                </button>
              </div>
            }
          </form>
        </section>

        @if (store.isOwner()) {
          <section hlmCard aria-labelledby="org-hand-over-title">
            <div hlmCardHeader>
              <h2 hlmCardTitle id="org-hand-over-title">Hand over</h2>
              <p hlmCardDescription>
                Make someone else the owner. You become an admin, and can't take it back yourself.
              </p>
            </div>
            <div hlmCardContent class="flex flex-wrap items-center gap-2">
              @if (successors().length === 0) {
                <p class="text-muted-foreground text-sm">
                  Add someone to the organization to hand it over to them.
                </p>
              } @else {
                <label class="sr-only" for="organization-successor">New owner</label>
                <hlm-select
                  [value]="successorId()"
                  [itemToString]="successorName"
                  (valueChange)="successorId.set($event!)"
                >
                  <hlm-select-trigger buttonId="organization-successor" class="w-56">
                    <hlm-select-value placeholder="Choose the new owner" />
                  </hlm-select-trigger>
                  <hlm-select-content *hlmSelectPortal>
                    @for (person of successors(); track person.id) {
                      <hlm-select-item [value]="person.id">{{ person.name }}</hlm-select-item>
                    }
                  </hlm-select-content>
                </hlm-select>
                <button
                  hlmBtn
                  variant="outline"
                  type="button"
                  class="relative isolate overflow-hidden"
                  appHoldToConfirm
                  [disabled]="!successorId() || busy()"
                  (confirmed)="handOver(org)"
                >
                  <span
                    class="hold-to-confirm-fill bg-primary/15 absolute inset-0 -z-10"
                    aria-hidden="true"
                  ></span>
                  <ng-icon name="lucideUserCheck" class="mr-2" />
                  Hold to hand over
                </button>
              }
            </div>
          </section>
        }

        <section
          hlmCard
          class="border-destructive/40"
          aria-labelledby="org-danger-title"
          data-testid="organization-danger-zone"
        >
          <div hlmCardHeader>
            <h2 hlmCardTitle id="org-danger-title">
              {{ store.isOwner() ? 'Delete the organization' : 'Leave the organization' }}
            </h2>
            <p hlmCardDescription>
              @if (onlyOrganization()) {
                It's your only organization, so you can't
                {{ store.isOwner() ? 'delete' : 'leave' }} it.
              } @else if (store.isOwner()) {
                Deletes its boards, offices, rooms and bookings for everyone in it. This can't be
                undone. To leave it instead, hand it over first.
              } @else {
                You lose its boards and meeting rooms until someone adds you again.
              }
            </p>
          </div>
          <div hlmCardContent>
            @if (store.isOwner()) {
              <button
                hlmBtn
                variant="destructive"
                type="button"
                class="relative isolate overflow-hidden"
                appHoldToConfirm
                [disabled]="onlyOrganization() || busy()"
                (confirmed)="deleteOrganization(org)"
              >
                <span
                  class="hold-to-confirm-fill bg-destructive/25 dark:bg-destructive/35 absolute inset-0 -z-10"
                  aria-hidden="true"
                ></span>
                <ng-icon name="lucideTrash2" class="mr-2" />
                Hold to delete {{ org.name }}
              </button>
            } @else {
              <button
                hlmBtn
                variant="outline"
                type="button"
                class="relative isolate overflow-hidden"
                appHoldToConfirm
                [disabled]="onlyOrganization() || busy()"
                (confirmed)="leave(org)"
              >
                <span
                  class="hold-to-confirm-fill bg-destructive/25 dark:bg-destructive/35 absolute inset-0 -z-10"
                  aria-hidden="true"
                ></span>
                <ng-icon name="lucideLogOut" class="mr-2" />
                Hold to leave {{ org.name }}
              </button>
            }
          </div>
        </section>
      </div>
    }
  `,
})
export class OrganizationGeneral {
  protected readonly store = inject(OrganizationStore);
  private readonly organizationService = inject(OrganizationService);
  private readonly router = inject(Router);

  protected readonly canEdit = computed(() => this.store.can('organization.edit'));

  /** The name and color being edited, starting from the organization's, and again whenever it changes. */
  protected readonly details = linkedSignal<CreateOrganizationInput>(() => {
    const org = this.store.currentOrg();
    return { name: org?.name ?? '', color: org?.color ?? '' };
  });
  protected readonly detailsForm = form(this.details, (path) => {
    required(path.name, { message: 'A name is required' });
    maxLength(path.name, MAX_ORG_NAME_LENGTH);
    readonly(path.name, { when: () => !this.canEdit() });
  });
  protected readonly saving = signal(false);

  /** Everyone the organization could be handed to: anyone in it but its owner. */
  protected readonly successors = computed(() =>
    this.store.members().filter((person) => person.id !== this.store.userId()),
  );
  protected readonly successorId = signal<string | null>(null);
  protected readonly successorName = (id: string): string =>
    this.successors().find((person) => person.id === id)?.name ?? '';

  /** Whether the person belongs to no other organization, so has nowhere to go. */
  protected readonly onlyOrganization = computed(() => !this.store.canSwitch());
  protected readonly busy = signal(false);

  protected changed(org: Organization): boolean {
    const { name, color } = this.details();
    return name.trim() !== org.name || color !== org.color;
  }

  protected pickColor(color: string): void {
    this.details.update((details) => ({ ...details, color }));
  }

  protected async save(org: Organization): Promise<void> {
    await submit(this.detailsForm, async () => {
      const name = this.details().name.trim();
      if (!name) {
        toast.error('A name is required.');
        return;
      }
      this.saving.set(true);
      try {
        await this.organizationService.updateOrganization(org.id, {
          name,
          color: this.details().color,
        });
        toast.success('Saved.');
      } catch (err) {
        console.error('Organization update failed:', err);
        toast.error("Couldn't save. Please try again.");
      } finally {
        this.saving.set(false);
      }
    });
  }

  protected async handOver(org: Organization): Promise<void> {
    const to = this.successors().find((person) => person.id === this.successorId());
    const from = this.store.userId();
    if (!to || !from) return;
    await this.run(
      () => this.organizationService.handOver(org.id, from, to.id),
      `${to.name} owns ${org.name} now.`,
      `Couldn't hand ${org.name} over. Please try again.`,
    );
    this.successorId.set(null);
  }

  protected async deleteOrganization(org: Organization): Promise<void> {
    const deleted = await this.run(
      () => this.organizationService.deleteOrganization(org.id),
      `Deleted ${org.name}.`,
      `Couldn't delete ${org.name}. Please try again.`,
    );
    if (deleted) await this.router.navigateByUrl('/');
  }

  protected async leave(org: Organization): Promise<void> {
    const uid = this.store.userId();
    if (!uid) return;
    const left = await this.run(
      () => this.organizationService.removeMember(org.id, uid),
      `You left ${org.name}.`,
      `Couldn't leave ${org.name}. Please try again.`,
    );
    if (left) await this.router.navigateByUrl('/');
  }

  /** Runs one of the owner's or a member's changes, saying how it went. */
  private async run(action: () => Promise<void>, done: string, failed: string): Promise<boolean> {
    this.busy.set(true);
    try {
      await action();
      toast.success(done);
      return true;
    } catch (err) {
      console.error('Organization change failed:', err);
      toast.error(failed);
      return false;
    } finally {
      this.busy.set(false);
    }
  }
}
