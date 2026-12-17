import { ChangeDetectionStrategy, Component, inject, signal, viewChild } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideCalendarDays,
  lucideDoorOpen,
  lucideKanban,
  lucideLayoutDashboard,
  lucideLogOut,
  lucidePlus,
  lucideSettings,
} from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import { HlmNavigationMenuImports } from '@spartan-ng/helm/navigation-menu';
import { AuthStore } from '../../core/auth/auth.store';
import { OrganizationStore } from '../../core/organization/organization.store';
import { OrganizationSwitcher } from '../../core/organization/organization-switcher';
import { OrganizationService } from '../../core/services/organization.service';
import { OrganizationFormDialog } from '../../features/organizations/organization-form-dialog/organization-form-dialog';
import { OrgMark } from '../../shared/components/org-mark/org-mark';
import { UserAvatar } from '../../shared/components/user-avatar/user-avatar';
import type { CreateOrganizationInput } from '../../shared/types/board';
import { ThemeToggle } from '../theme-toggle/theme-toggle';

@Component({
  selector: 'app-main-nav',
  imports: [
    HlmButton,
    HlmDropdownMenuImports,
    HlmNavigationMenuImports,
    NgIcon,
    OrganizationFormDialog,
    OrgMark,
    RouterLink,
    RouterLinkActive,
    ThemeToggle,
    UserAvatar,
  ],
  providers: [
    provideIcons({
      lucideCalendarDays,
      lucideDoorOpen,
      lucideKanban,
      lucideLayoutDashboard,
      lucideLogOut,
      lucidePlus,
      lucideSettings,
    }),
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="bg-background flex items-center gap-4 border-b px-4 py-2">
      <!-- On a phone the tabs show only their icons, so all four fit beside the account menu. -->
      <nav hlmNavigationMenu>
        <ul hlmNavigationMenuList class="gap-1">
          <li hlmNavigationMenuItem>
            <a
              hlmNavigationMenuLink
              routerLink="/"
              routerLinkActive="bg-accent text-accent-foreground"
              [routerLinkActiveOptions]="{ exact: true }"
            >
              <ng-icon name="lucideLayoutDashboard" />
              <span class="sr-only sm:not-sr-only">Dashboard</span>
            </a>
          </li>
          <li hlmNavigationMenuItem>
            <a
              hlmNavigationMenuLink
              routerLink="/agenda"
              routerLinkActive="bg-accent text-accent-foreground"
            >
              <ng-icon name="lucideCalendarDays" />
              <span class="sr-only sm:not-sr-only">Agenda</span>
            </a>
          </li>
          <li hlmNavigationMenuItem>
            <a
              hlmNavigationMenuLink
              routerLink="/board"
              routerLinkActive="bg-accent text-accent-foreground"
            >
              <ng-icon name="lucideKanban" />
              <span class="sr-only sm:not-sr-only">Board</span>
            </a>
          </li>
          <li hlmNavigationMenuItem>
            <a
              hlmNavigationMenuLink
              routerLink="/rooms"
              routerLinkActive="bg-accent text-accent-foreground"
            >
              <ng-icon name="lucideDoorOpen" />
              <span class="sr-only sm:not-sr-only">Rooms</span>
            </a>
          </li>
        </ul>
      </nav>

      <div class="ml-auto flex items-center gap-2">
        <app-theme-toggle />

        @if (authStore.user(); as user) {
          @if (organizations.currentOrg(); as org) {
            <span class="hidden max-w-48 truncate text-sm font-medium lg:inline" aria-hidden="true">
              {{ org.name }}
            </span>
          }
          <button
            hlmBtn
            variant="ghost"
            size="icon"
            class="relative rounded-full"
            [hlmDropdownMenuTrigger]="userMenu"
            [attr.aria-label]="accountLabel()"
          >
            <app-user-avatar
              [name]="user.displayName || user.email || 'User'"
              [photoURL]="user.photoURL"
              size="small"
              [showTooltip]="false"
            />
            @if (organizations.currentOrg(); as org) {
              <app-org-mark
                class="ring-background absolute -right-0.5 -bottom-0.5 ring-2"
                [name]="org.name"
                [color]="org.color"
                size="xs"
              />
            }
          </button>

          <ng-template #userMenu>
            <hlm-dropdown-menu class="w-64">
              <div class="px-2 py-1.5">
                <p class="truncate text-sm font-medium">{{ user.displayName || 'User' }}</p>
                <p class="text-muted-foreground truncate text-xs">{{ user.email }}</p>
              </div>
              <hlm-dropdown-menu-separator />
              <hlm-dropdown-menu-label class="text-muted-foreground text-xs font-normal">
                Organizations
              </hlm-dropdown-menu-label>
              <hlm-dropdown-menu-group>
                @for (org of organizations.organizations() ?? []; track org.id) {
                  <button
                    hlmDropdownMenuRadio
                    [checked]="org.id === organizations.currentOrgId()"
                    [keepOpen]="false"
                    [disabled]="switcher.switching()"
                    (triggered)="switcher.switchTo(org.id)"
                  >
                    <app-org-mark [name]="org.name" [color]="org.color" size="sm" />
                    <span class="truncate">{{ org.name }}</span>
                    <hlm-dropdown-menu-radio-indicator />
                  </button>
                }
              </hlm-dropdown-menu-group>
              @if (organizations.currentOrg()) {
                <a hlmDropdownMenuItem routerLink="/organization">
                  <ng-icon name="lucideSettings" class="mr-2" />
                  Organization settings
                </a>
              }
              <button hlmDropdownMenuItem (triggered)="createDialog().open()">
                <ng-icon name="lucidePlus" class="mr-2" />
                New organization
              </button>
              <hlm-dropdown-menu-separator />
              <button hlmDropdownMenuItem (click)="signOut()">
                <ng-icon name="lucideLogOut" class="mr-2" />
                Sign out
              </button>
            </hlm-dropdown-menu>
          </ng-template>
        }
      </div>
    </div>

    <app-organization-form-dialog [saveHandler]="createOrganization" />
  `,
})
export class MainNav {
  protected readonly authStore = inject(AuthStore);
  protected readonly organizations = inject(OrganizationStore);
  protected readonly switcher = inject(OrganizationSwitcher);
  private readonly organizationService = inject(OrganizationService);

  /* v8 ignore start -- Angular's viewChild signal getter is not tracked as invoked by V8 in tests @preserve */
  protected readonly createDialog = viewChild.required(OrganizationFormDialog);
  /* v8 ignore stop -- @preserve */

  /** Names the organization too, since the menu is where it's switched. */
  protected accountLabel(): string {
    const org = this.organizations.currentOrg();
    return org ? `Account menu, in ${org.name}` : 'Account menu';
  }

  /** Makes an organization the person owns, then switches to it. */
  protected readonly createOrganization = async (input: CreateOrganizationInput) => {
    const uid = this.authStore.user()?.uid;
    if (!uid) throw new Error('Not authenticated');
    const orgId = await this.organizationService.createOrganization(input, uid);
    void this.switcher.switchToWhenJoined(orgId);
  };

  protected readonly isLoggingOut = signal(false);

  protected async signOut(): Promise<void> {
    this.isLoggingOut.set(true);
    try {
      await this.authStore.logout();
    } finally {
      this.isLoggingOut.set(false);
    }
  }
}
