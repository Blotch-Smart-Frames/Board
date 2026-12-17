import { Service, inject, signal } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { filter, firstValueFrom, timeout } from 'rxjs';
import { OrganizationStore } from './organization.store';
import { OrgTransition } from './org-transition';
import type { Organization } from '../../shared/types/board';

/** Pages that show one board or office, which belongs to the organization being left. */
const ORG_PAGES: readonly [pattern: RegExp, home: string][] = [
  [/^\/board\/./, '/board'],
  [/^\/rooms\/./, '/rooms'],
];

const face = (org: Organization) => ({ name: org.name, color: org.color });

/** How long a new organization has to turn up among the person's before switching to it is given up. */
export const JOIN_TIMEOUT_MS = 10_000;

/**
 * Switches the organization being worked in, with the transition that makes
 * it plain a switch is happening. The switch lands halfway through, while
 * the new organization fills the screen, and a page showing one of the old
 * organization's boards or offices goes back to that page's list.
 */
@Service()
export class OrganizationSwitcher {
  private readonly store = inject(OrganizationStore);
  private readonly transition = inject(OrgTransition);
  private readonly router = inject(Router);

  private readonly organizations$ = toObservable(this.store.organizations);

  /** Whether a switch is playing. */
  readonly switching = signal(false);

  /**
   * Switches to an organization the person has just made or joined, once it
   * turns up among theirs, which takes a moment.
   */
  async switchToWhenJoined(orgId: string): Promise<void> {
    try {
      await firstValueFrom(
        this.organizations$.pipe(
          filter((orgs) => !!orgs?.some((org) => org.id === orgId)),
          timeout(JOIN_TIMEOUT_MS),
        ),
      );
    } catch {
      return;
    }
    await this.switchTo(orgId);
  }

  /**
   * Switches to one of the person's organizations. Does nothing for the current
   * one, one that isn't theirs, or while another switch plays. With `stay`, the
   * page stays put: for one of that organization's own boards, opened while
   * working in another.
   */
  async switchTo(orgId: string, { stay = false }: { stay?: boolean } = {}): Promise<void> {
    const to = this.store.organizations()?.find((org) => org.id === orgId);
    if (!to || orgId === this.store.currentOrgId() || this.switching()) return;
    const from = this.store.currentOrg();

    this.switching.set(true);
    try {
      await this.transition.play({
        from: from ? face(from) : null,
        to: face(to),
        midpoint: () => {
          this.store.switchTo(orgId);
          if (!stay) this.leaveOrgPage();
        },
      });
    } finally {
      this.switching.set(false);
    }
  }

  private leaveOrgPage(): void {
    const path = this.router.url.split(/[?#]/)[0]!;
    const home = ORG_PAGES.find(([pattern]) => pattern.test(path))?.[1];
    if (home) void this.router.navigateByUrl(home);
  }
}
