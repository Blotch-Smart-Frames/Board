import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { FormField, email, form, required, submit } from '@angular/forms/signals';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideMailX, lucideUserMinus, lucideUserPlus } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { OrganizationStore, type OrgPerson } from '../../../core/organization/organization.store';
import { OrganizationService } from '../../../core/services/organization.service';
import { UserService } from '../../../core/services/user.service';
import { UserAvatar } from '../../../shared/components/user-avatar/user-avatar';
import {
  BUILT_IN_ROLES,
  canGrant,
  rolePermissions,
  roleName,
  type OrganizationInvite,
  type OrgRoleId,
} from '../../../shared/types/board';

/** A role someone can be given: any but the owner's, of which there's only ever one. */
type RoleChoice = { id: OrgRoleId; name: string };

/**
 * Who's in the organization and who's been invited, and, for people whose
 * role allows it, adding, inviting and removing people and changing their
 * roles. No one gives, changes or takes away a role with permissions they
 * don't hold themselves; Firestore rules hold everyone to the same.
 */
@Component({
  selector: 'app-organization-members',
  imports: [
    FormField,
    HlmBadge,
    HlmButton,
    HlmCardImports,
    HlmFieldImports,
    HlmInput,
    HlmSelectImports,
    HlmSkeleton,
    HlmSpinner,
    NgIcon,
    UserAvatar,
  ],
  providers: [provideIcons({ lucideMailX, lucideUserMinus, lucideUserPlus })],
  template: `
    <div class="flex flex-col gap-6">
      @if (store.can('members.add')) {
        <section hlmCard aria-labelledby="org-add-title">
          <div hlmCardHeader>
            <h2 hlmCardTitle id="org-add-title">Add people</h2>
            <p hlmCardDescription>
              Someone who has used Board joins straight away. Anyone else is invited, and joins when
              they first sign in with that address.
            </p>
          </div>

          <form
            hlmCardContent
            class="flex flex-col gap-2"
            (submit)="$event.preventDefault(); add()"
          >
            <div hlmField>
              <div class="flex flex-wrap gap-2">
                <!-- Someone else's address, so no autofill, and each password manager's opt-out
                     attribute keeps it from offering one of yours. -->
                <input
                  hlmInput
                  class="min-w-56 flex-1"
                  type="email"
                  placeholder="Email address"
                  aria-label="Email address to add"
                  autocomplete="off"
                  data-lpignore="true"
                  data-1p-ignore
                  data-bwignore
                  data-form-type="other"
                  data-protonpass-ignore="true"
                  [formField]="addForm.email"
                />
                <label class="sr-only" for="org-add-role">Role for the person added</label>
                <hlm-select
                  [value]="addRole()"
                  [itemToString]="roleLabel"
                  (valueChange)="addRole.set($event!)"
                >
                  <hlm-select-trigger buttonId="org-add-role" class="w-40">
                    <hlm-select-value />
                  </hlm-select-trigger>
                  <hlm-select-content *hlmSelectPortal>
                    @for (choice of grantableRoles(); track choice.id) {
                      <hlm-select-item [value]="choice.id">{{ choice.name }}</hlm-select-item>
                    }
                  </hlm-select-content>
                </hlm-select>
                <button
                  hlmBtn
                  type="submit"
                  [disabled]="addForm().invalid() || adding() || !addModel().email.trim()"
                >
                  @if (adding()) {
                    <hlm-spinner class="size-4" />
                  } @else {
                    <ng-icon name="lucideUserPlus" class="mr-2" />
                    Add
                  }
                </button>
              </div>
              @for (err of addForm.email().errors(); track err.kind) {
                <hlm-field-error forceShow>{{ err.message }}</hlm-field-error>
              }
            </div>
          </form>
        </section>
      }

      <section hlmCard aria-labelledby="org-members-title">
        <div hlmCardHeader>
          <h2 hlmCardTitle id="org-members-title">Members</h2>
          <p hlmCardDescription>
            {{ store.members().length }} {{ store.members().length === 1 ? 'person' : 'people' }} in
            {{ store.currentOrg()?.name }}.
          </p>
        </div>
        <div hlmCardContent>
          @if (!store.membersLoaded()) {
            <ul class="flex flex-col gap-3" aria-label="Loading members">
              @for (row of [1, 2, 3]; track row) {
                <li class="flex items-center gap-3">
                  <hlm-skeleton class="size-10 rounded-full" />
                  <div class="flex flex-1 flex-col gap-1.5">
                    <hlm-skeleton class="h-4 w-32" />
                    <hlm-skeleton class="h-3 w-48" />
                  </div>
                </li>
              }
            </ul>
          } @else {
            <ul class="flex flex-col gap-3" aria-label="Members">
              @for (person of store.members(); track person.id) {
                <li class="flex items-center gap-3">
                  <app-user-avatar
                    [name]="person.name"
                    [photoURL]="person.photoURL"
                    size="medium"
                    [showTooltip]="false"
                  />
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-2">
                      <span class="truncate text-sm font-medium">{{ person.name }}</span>
                      @if (person.id === store.userId()) {
                        <span class="text-muted-foreground text-xs">(you)</span>
                      }
                    </div>
                    <p class="text-muted-foreground truncate text-xs">{{ person.email }}</p>
                  </div>
                  @let choices = roleChoices(person);
                  @if (choices.length > 0) {
                    <label class="sr-only" [for]="'org-role-' + person.id">
                      Role for {{ person.name }}
                    </label>
                    <hlm-select
                      class="shrink-0"
                      [value]="person.role"
                      [itemToString]="roleLabel"
                      [disabled]="busyIds().has(person.id)"
                      (valueChange)="changeRole(person, $event!)"
                    >
                      <hlm-select-trigger [buttonId]="'org-role-' + person.id" class="w-40">
                        <hlm-select-value />
                      </hlm-select-trigger>
                      <hlm-select-content *hlmSelectPortal>
                        @for (choice of choices; track choice.id) {
                          <hlm-select-item [value]="choice.id">{{ choice.name }}</hlm-select-item>
                        }
                      </hlm-select-content>
                    </hlm-select>
                  } @else {
                    <span hlmBadge variant="secondary">{{ person.roleName }}</span>
                  }
                  <div class="flex w-9 shrink-0 justify-center">
                    @if (busyIds().has(person.id)) {
                      <hlm-spinner class="size-4" />
                    } @else if (canRemove(person)) {
                      <button
                        hlmBtn
                        variant="ghost"
                        size="icon"
                        type="button"
                        [attr.aria-label]="'Remove ' + person.name + ' from the organization'"
                        (click)="remove(person)"
                      >
                        <ng-icon name="lucideUserMinus" />
                      </button>
                    }
                  </div>
                </li>
              }
            </ul>
          }
        </div>
      </section>

      @if (store.invites()?.length) {
        <section hlmCard aria-labelledby="org-invites-title">
          <div hlmCardHeader>
            <h2 hlmCardTitle id="org-invites-title">Invited</h2>
            <p hlmCardDescription>They join when they first sign in to Board with the address.</p>
          </div>
          <ul hlmCardContent class="flex flex-col gap-3" aria-label="Invited">
            @for (invite of store.invites(); track invite.id) {
              <li class="flex items-center gap-3">
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm font-medium">{{ invite.email }}</p>
                  <p class="text-muted-foreground truncate text-xs">
                    Invited by {{ inviterName(invite) }}
                  </p>
                </div>
                <span hlmBadge variant="secondary">{{ roleLabel(invite.role) }}</span>
                <div class="flex w-9 shrink-0 justify-center">
                  @if (busyIds().has(invite.id)) {
                    <hlm-spinner class="size-4" />
                  } @else if (store.can('members.add')) {
                    <button
                      hlmBtn
                      variant="ghost"
                      size="icon"
                      type="button"
                      [attr.aria-label]="'Cancel the invitation to ' + invite.email"
                      (click)="cancelInvite(invite)"
                    >
                      <ng-icon name="lucideMailX" />
                    </button>
                  }
                </div>
              </li>
            }
          </ul>
        </section>
      }
    </div>
  `,
})
export class OrganizationMembers {
  protected readonly store = inject(OrganizationStore);
  private readonly organizationService = inject(OrganizationService);
  private readonly userService = inject(UserService);

  /** Every role but the owner's, built-in roles first. */
  private readonly assignableRoles = computed<RoleChoice[]>(() => [
    ...BUILT_IN_ROLES.filter((role) => role !== 'owner').map((id) => ({
      id,
      name: roleName(id),
    })),
    ...this.store.customRoles().map(({ id, name }) => ({ id, name })),
  ]);

  /** The roles the person may hand out: those that let their holder do nothing the person can't. */
  protected readonly grantableRoles = computed(() =>
    this.assignableRoles().filter((choice) => this.mayGrant(choice.id)),
  );

  protected readonly addModel = signal({ email: '' });
  protected readonly addForm = form(this.addModel, (path) => {
    required(path.email, { message: 'An email address is required' });
    email(path.email, { message: 'Enter a valid email address' });
  });
  /**
   * The role the next person added gets: a member's, unless the person can't
   * hand that out. Anyone who can add people can give some role: their own,
   * if nothing else.
   */
  protected readonly addRole = linkedSignal<OrgRoleId | undefined>(() => {
    const ids = this.grantableRoles().map((choice) => choice.id);
    return ids.includes('member') ? 'member' : ids[0];
  });
  protected readonly adding = signal(false);

  /** People and invitations with a change still running; each row waits only for its own. */
  protected readonly busyIds = signal<ReadonlySet<string>>(new Set());

  protected readonly roleLabel = (role: OrgRoleId): string =>
    roleName(role, this.store.customRoles());

  /** The roles `person` can be moved between: none for the owner, the person themselves, or a stronger role. */
  protected roleChoices(person: OrgPerson): RoleChoice[] {
    if (!this.canChange(person, 'roles.assign')) return [];
    return this.grantableRoles();
  }

  protected canRemove(person: OrgPerson): boolean {
    return this.canChange(person, 'members.remove');
  }

  protected inviterName(invite: OrganizationInvite): string {
    return (
      this.store.members().find((person) => person.id === invite.invitedBy)?.name ??
      'someone who has left'
    );
  }

  protected async add(): Promise<void> {
    await submit(this.addForm, async () => {
      const org = this.store.currentOrg();
      const me = this.store.userId();
      if (!org || !me) return;
      const address = this.addModel().email.trim().toLowerCase();
      // Anyone who sees the form has a role to give.
      const role = this.addRole()!;
      const label = this.roleLabel(role);
      if (this.store.members().some((person) => person.email.toLowerCase() === address)) {
        toast.error(`${address} is already in ${org.name}.`);
        return;
      }
      if (this.store.invites()?.some((invite) => invite.email === address)) {
        toast.error(`${address} has already been invited.`);
        return;
      }

      this.adding.set(true);
      try {
        const uid = await this.userService.findUserIdByEmail(address);
        if (uid && this.store.memberIds().has(uid)) {
          toast.error(`${address} is already in ${org.name}.`);
          return;
        }
        if (uid) {
          await this.organizationService.addMember(org.id, uid, role, me);
          toast.success(`Added ${address} as ${label}.`);
        } else {
          await this.organizationService.invite(org.id, address, role, me);
          toast.success(`Invited ${address}. They'll join as ${label} when they first sign in.`);
        }
        // Only if the field still holds that address: the next may have been
        // typed in while this one saved.
        if (this.addModel().email.trim().toLowerCase() === address) {
          this.addModel.set({ email: '' });
          this.addForm().reset();
        }
      } catch (err) {
        console.error('Adding to the organization failed:', err);
        toast.error(`Couldn't add ${address}. Please try again.`);
      } finally {
        this.adding.set(false);
      }
    });
  }

  protected changeRole(person: OrgPerson, role: OrgRoleId): Promise<void> {
    const orgId = this.store.currentOrgId();
    if (!orgId || role === person.role) return Promise.resolve();
    return this.run(
      person.id,
      () => this.organizationService.setRole(orgId, person.id, role),
      `Couldn't change ${person.name}'s role. Please try again.`,
    );
  }

  protected remove(person: OrgPerson): Promise<void> {
    const orgId = this.store.currentOrgId();
    if (!orgId) return Promise.resolve();
    return this.run(
      person.id,
      () => this.organizationService.removeMember(orgId, person.id),
      `Couldn't remove ${person.name}. Please try again.`,
    );
  }

  protected cancelInvite(invite: OrganizationInvite): Promise<void> {
    const orgId = this.store.currentOrgId();
    if (!orgId) return Promise.resolve();
    return this.run(
      invite.id,
      () => this.organizationService.deleteInvite(orgId, invite.email),
      `Couldn't cancel the invitation to ${invite.email}. Please try again.`,
    );
  }

  /**
   * Whether the person may change `person` with `permission`: never the owner
   * or themselves, and only someone whose role they could have handed out.
   */
  private canChange(person: OrgPerson, permission: 'roles.assign' | 'members.remove'): boolean {
    return (
      person.id !== this.store.userId() &&
      person.role !== 'owner' &&
      this.store.can(permission) &&
      this.mayGrant(person.role)
    );
  }

  private mayGrant(role: OrgRoleId): boolean {
    return canGrant(this.store.permissions(), rolePermissions(role, this.store.customRoles()));
  }

  private async run(id: string, action: () => Promise<void>, failed: string): Promise<void> {
    this.busyIds.update((ids) => new Set(ids).add(id));
    try {
      await action();
    } catch (err) {
      console.error('Organization member change failed:', err);
      toast.error(failed);
    } finally {
      this.busyIds.update((ids) => {
        const next = new Set(ids);
        next.delete(id);
        return next;
      });
    }
  }
}
