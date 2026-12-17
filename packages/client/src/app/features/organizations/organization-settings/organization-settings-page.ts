import { Component, computed, inject, signal } from '@angular/core';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmTabsImports } from '@spartan-ng/helm/tabs';
import { OrganizationStore } from '../../../core/organization/organization.store';
import { OrgMark } from '../../../shared/components/org-mark/org-mark';
import { roleName } from '../../../shared/types/board';
import { OrganizationGeneral } from './organization-general';
import { OrganizationMembers } from './organization-members';
import { OrganizationRoles } from './organization-roles';

export type SettingsTab = 'general' | 'members' | 'roles';

/**
 * The organization being worked in: its name and color, its people and its
 * roles. Everyone in it can see them; what they can change depends on their
 * role.
 */
@Component({
  selector: 'app-organization-settings-page',
  imports: [
    HlmSkeleton,
    HlmTabsImports,
    OrgMark,
    OrganizationGeneral,
    OrganizationMembers,
    OrganizationRoles,
  ],
  host: { class: 'block h-full overflow-y-auto' },
  template: `
    <div class="mx-auto flex max-w-4xl flex-col gap-6 px-4 py-6 sm:px-6">
      @if (store.currentOrg(); as org) {
        <header class="flex items-center gap-4">
          <app-org-mark [name]="org.name" [color]="org.color" size="lg" />
          <div class="min-w-0">
            <h1 class="truncate text-2xl font-semibold">{{ org.name }}</h1>
            <p class="text-muted-foreground text-sm">Your role: {{ roleName() }}</p>
          </div>
        </header>

        <hlm-tabs [tab]="tab()" (tabActivated)="tab.set($any($event))" class="flex flex-col gap-4">
          <hlm-tabs-list class="w-fit" aria-label="Organization settings">
            <button hlmTabsTrigger="general">General</button>
            <button hlmTabsTrigger="members">Members</button>
            <button hlmTabsTrigger="roles">Roles</button>
          </hlm-tabs-list>
          <div hlmTabsContent="general"><app-organization-general /></div>
          <div hlmTabsContent="members"><app-organization-members /></div>
          <div hlmTabsContent="roles"><app-organization-roles /></div>
        </hlm-tabs>
      } @else {
        <div class="flex items-center gap-4" aria-label="Loading the organization">
          <hlm-skeleton class="size-12 rounded-xl" />
          <div class="flex flex-col gap-2">
            <hlm-skeleton class="h-7 w-56" />
            <hlm-skeleton class="h-4 w-32" />
          </div>
        </div>
        <hlm-skeleton class="h-9 w-64" />
        <hlm-skeleton class="h-64 w-full rounded-xl" />
      }
    </div>
  `,
})
export class OrganizationSettingsPage {
  protected readonly store = inject(OrganizationStore);
  protected readonly tab = signal<SettingsTab>('general');

  protected readonly roleName = computed(() => {
    const role = this.store.role();
    return role ? roleName(role, this.store.customRoles()) : '';
  });
}
