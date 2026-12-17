import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideCheck, lucideMinus, lucidePencil, lucidePlus, lucideTrash2 } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { OrganizationStore } from '../../../core/organization/organization.store';
import { OrganizationService } from '../../../core/services/organization.service';
import { HoldToConfirm } from '../../../shared/components/hold-to-confirm/hold-to-confirm';
import {
  BUILT_IN_ROLES,
  BUILT_IN_ROLE_INFO,
  MAX_CUSTOM_ROLES,
  ORG_PERMISSION_GROUPS,
  ORG_PERMISSION_INFO,
  canGrant,
  rolePermissions,
  type OrganizationRole,
  type OrgPermission,
  type RoleInput,
} from '../../../shared/types/board';
import { RoleEditorDialog } from '../role-editor-dialog/role-editor-dialog';

/** A column of the permission table: one role and what it may do. */
type RoleColumn = { id: string; name: string; permissions: ReadonlySet<OrgPermission> };

/**
 * What each role in the organization may do, side by side, and the
 * organization's own roles: made, changed and deleted by people whose role
 * lets them manage roles, within their own permissions.
 */
@Component({
  selector: 'app-organization-roles',
  imports: [HlmButton, HlmCardImports, HlmSpinner, HoldToConfirm, NgIcon, RoleEditorDialog],
  providers: [provideIcons({ lucideCheck, lucideMinus, lucidePencil, lucidePlus, lucideTrash2 })],
  template: `
    <div class="flex flex-col gap-6">
      <section hlmCard aria-labelledby="org-roles-table-title">
        <div hlmCardHeader>
          <h2 hlmCardTitle id="org-roles-table-title">What each role can do</h2>
          <p hlmCardDescription>
            The built-in roles are the same in every organization. Owners can also hand the
            organization over, and delete it.
          </p>
        </div>
        <div hlmCardContent class="overflow-x-auto">
          <table class="w-full border-collapse text-sm">
            <thead>
              <tr class="border-b">
                <th scope="col" class="py-2 pr-4 text-left font-medium">Permission</th>
                @for (column of columns(); track column.id) {
                  <th scope="col" class="px-2 py-2 text-center font-medium whitespace-nowrap">
                    {{ column.name }}
                  </th>
                }
              </tr>
            </thead>
            @for (group of groups; track group.label) {
              <tbody>
                <tr>
                  <th
                    scope="colgroup"
                    class="text-muted-foreground pt-4 pb-1 text-left text-xs font-medium"
                    [attr.colspan]="columns().length + 1"
                  >
                    {{ group.label }}
                  </th>
                </tr>
                @for (permission of group.permissions; track permission) {
                  <tr class="border-b last:border-0">
                    <th scope="row" class="py-2 pr-4 text-left font-normal">
                      <span class="block">{{ info[permission].label }}</span>
                      <span class="text-muted-foreground block text-xs">
                        {{ info[permission].description }}
                      </span>
                    </th>
                    @for (column of columns(); track column.id) {
                      <td class="px-2 py-2 text-center">
                        @if (column.permissions.has(permission)) {
                          <ng-icon name="lucideCheck" class="text-primary" aria-hidden="true" />
                          <span class="sr-only">Yes</span>
                        } @else {
                          <ng-icon
                            name="lucideMinus"
                            class="text-muted-foreground/50"
                            aria-hidden="true"
                          />
                          <span class="sr-only">No</span>
                        }
                      </td>
                    }
                  </tr>
                }
              </tbody>
            }
          </table>
        </div>
      </section>

      <section hlmCard aria-labelledby="org-custom-roles-title">
        <div hlmCardHeader>
          <h2 hlmCardTitle id="org-custom-roles-title">Custom roles</h2>
          <p hlmCardDescription>
            Roles of the organization's own, made from any of the permissions above.
          </p>
          @if (canManage()) {
            <div hlmCardAction>
              <button
                hlmBtn
                variant="outline"
                size="sm"
                type="button"
                [disabled]="store.customRoles().length >= maxRoles"
                (click)="editor().open()"
              >
                <ng-icon name="lucidePlus" class="mr-2" />
                New role
              </button>
            </div>
          }
        </div>
        <div hlmCardContent>
          @if (store.customRoles().length === 0) {
            <p class="text-muted-foreground text-sm">
              @if (canManage()) {
                None yet. Make one for people who need more, or less, than a built-in role gives.
              } @else {
                None yet.
              }
            </p>
          } @else {
            <ul class="flex flex-col gap-3" aria-label="Custom roles">
              @for (role of store.customRoles(); track role.id) {
                @let holders = holderCount(role);
                <li class="flex items-center gap-3">
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-sm font-medium">{{ role.name }}</p>
                    <p class="text-muted-foreground text-xs">
                      {{ role.permissions.length }}
                      {{ role.permissions.length === 1 ? 'permission' : 'permissions' }} · held by
                      {{ holders }} {{ holders === 1 ? 'person' : 'people' }}
                    </p>
                  </div>
                  @if (canChange(role)) {
                    @if (busyId() === role.id) {
                      <hlm-spinner class="size-4" />
                    } @else {
                      <button
                        hlmBtn
                        variant="ghost"
                        size="icon"
                        type="button"
                        [attr.aria-label]="'Edit ' + role.name"
                        (click)="editor().open(role)"
                      >
                        <ng-icon name="lucidePencil" />
                      </button>
                      <button
                        hlmBtn
                        variant="ghost"
                        size="icon"
                        type="button"
                        class="relative isolate overflow-hidden"
                        appHoldToConfirm
                        [attr.aria-label]="'Hold to delete ' + role.name"
                        [attr.title]="deleteHint(holders)"
                        [disabled]="holders > 0 && !store.can('roles.assign')"
                        (confirmed)="deleteRole(role)"
                      >
                        <span
                          class="hold-to-confirm-fill bg-destructive/25 dark:bg-destructive/35 absolute inset-0 -z-10"
                          aria-hidden="true"
                        ></span>
                        <ng-icon name="lucideTrash2" />
                      </button>
                    }
                  }
                </li>
              }
            </ul>
          }
        </div>
      </section>
    </div>

    <app-role-editor-dialog
      [grantable]="store.permissions()"
      [takenNames]="takenNames()"
      [saveHandler]="saveRole"
    />
  `,
})
export class OrganizationRoles {
  protected readonly store = inject(OrganizationStore);
  private readonly organizationService = inject(OrganizationService);

  /* v8 ignore start -- Angular's viewChild signal getter is not tracked as invoked by V8 in tests @preserve */
  protected readonly editor = viewChild.required(RoleEditorDialog);
  /* v8 ignore stop -- @preserve */

  protected readonly groups = ORG_PERMISSION_GROUPS;
  protected readonly info = ORG_PERMISSION_INFO;
  protected readonly maxRoles = MAX_CUSTOM_ROLES;
  protected readonly busyId = signal<string | null>(null);

  protected readonly canManage = computed(() => this.store.can('roles.manage'));

  protected readonly columns = computed<RoleColumn[]>(() => [
    ...BUILT_IN_ROLES.map((id) => ({
      id,
      name: BUILT_IN_ROLE_INFO[id].name,
      permissions: rolePermissions(id),
    })),
    ...this.store.customRoles().map((role) => ({
      id: role.id,
      name: role.name,
      permissions: rolePermissions(role.id, this.store.customRoles()),
    })),
  ]);

  /** Names a role being made or edited can't take: the built-in roles' and the custom ones'. */
  protected readonly takenNames = computed(() => this.columns().map((column) => column.name));

  /** Makes a role, or changes one; the role being changed keeps its own name. */
  protected readonly saveRole = async (input: RoleInput, role: OrganizationRole | null) => {
    const orgId = this.store.currentOrgId();
    if (!orgId) throw new Error('No organization');
    if (role) await this.organizationService.updateRole(orgId, role.id, input);
    else await this.organizationService.createRole(orgId, input);
    toast.success(role ? `Saved ${input.name}.` : `Made ${input.name}.`);
  };

  protected holderCount(role: OrganizationRole): number {
    return this.store.members().filter((person) => person.role === role.id).length;
  }

  /** Whether the person may change or delete `role`: only one within their own permissions. */
  protected canChange(role: OrganizationRole): boolean {
    return (
      this.canManage() &&
      canGrant(this.store.permissions(), rolePermissions(role.id, this.store.customRoles()))
    );
  }

  protected deleteHint(holders: number): string {
    if (holders === 0) return 'Nobody holds it.';
    if (!this.store.can('roles.assign')) {
      return 'People hold it, and only someone who can change roles can move them off it.';
    }
    return holders === 1
      ? 'The person who holds it becomes a member.'
      : 'Its holders become members.';
  }

  protected async deleteRole(role: OrganizationRole): Promise<void> {
    const orgId = this.store.currentOrgId();
    if (!orgId) return;
    const holderIds = this.store
      .members()
      .filter((person) => person.role === role.id)
      .map((person) => person.id);
    this.busyId.set(role.id);
    try {
      await this.organizationService.deleteRole(orgId, role.id, holderIds);
      toast.success(`Deleted ${role.name}.`);
    } catch (err) {
      console.error('Role delete failed:', err);
      toast.error(`Couldn't delete ${role.name}. Please try again.`);
    } finally {
      this.busyId.set(null);
    }
  }
}
