import { DOCUMENT } from '@angular/common';
import { Component, computed, effect, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { HlmToaster } from '@spartan-ng/helm/sonner';
import { toast } from '@spartan-ng/brain/sonner';
import { AuthStore } from './core/auth/auth.store';
import { ThemeService } from './core/theme/theme.service';
import { VersionCheckService } from './core/version/version-check.service';
import { OrganizationStore } from './core/organization/organization.store';
import { isPublicPath } from './core/config/public-paths';
import { MainNav } from './layout/main-nav/main-nav';
import { OrgTransitionOverlay } from './layout/org-transition/org-transition-overlay';
import { SignInPage } from './layout/sign-in-page/sign-in-page';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, HlmSpinner, HlmToaster, MainNav, OrgTransitionOverlay, SignInPage],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  protected readonly authStore = inject(AuthStore);
  // Injected so its constructor (which wires the dark-mode class effect) runs at bootstrap.
  private readonly themeService = inject(ThemeService);
  private readonly versionCheck = inject(VersionCheckService);
  // Injected so it takes up invitations, and makes a first organization, at sign-in.
  private readonly organizationStore = inject(OrganizationStore);
  private notifiedNewVersion = false;

  /** The current path; before the first navigation ends, the one the page loaded at. */
  private readonly path = toSignal(
    inject(Router).events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
    ),
    { initialValue: inject(DOCUMENT).location.pathname },
  );
  /** Pages like a room's walk-up page work without signing in and without the app's navigation. */
  protected readonly isPublicRoute = computed(() => isPublicPath(this.path()));

  constructor() {
    // Fire a persistent update toast once a new deployment is detected. The
    // guard avoids re-showing it on every poll interval — sonner would happily
    // re-render otherwise.
    effect(() => {
      if (this.versionCheck.hasNewVersion() && !this.notifiedNewVersion) {
        this.notifiedNewVersion = true;
        toast('New version available', {
          description: 'Reload the page to update.',
          duration: Infinity,
          action: { label: 'Reload', onClick: () => window.location.reload() },
        });
      }
    });
  }
}
