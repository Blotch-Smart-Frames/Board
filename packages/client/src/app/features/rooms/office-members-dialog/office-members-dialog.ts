import { Component, computed, input, signal, viewChild } from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideUserMinus } from '@ng-icons/lucide';
import { HlmAlert, HlmAlertDescription } from '@spartan-ng/helm/alert';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { UserAvatar } from '../../../shared/components/user-avatar/user-avatar';
import { ShareInviteForm } from '../../collaboration/board-settings-dialog/share-invite-form/share-invite-form';
import { OFFICE_ROLE_LABELS, type OfficeRole } from '../../../shared/types/board';
import type { OfficeMember } from '../data/office.store';

/** A role someone can be given: there's only ever one owner. */
export type AssignableRole = Exclude<OfficeRole, 'owner'>;

/**
 * Who's in an office, and (for admins) adding and removing people and
 * choosing their roles. Only the owner makes someone an admin; admins make
 * members room managers and back, and remove either, but not other admins.
 * firestore.rules enforces the same.
 */
@Component({
  selector: 'app-office-members-dialog',
  imports: [
    HlmAlert,
    HlmAlertDescription,
    HlmBadge,
    HlmButton,
    HlmDialogImports,
    HlmInput,
    HlmSpinner,
    NgIcon,
    ShareInviteForm,
    UserAvatar,
  ],
  providers: [provideIcons({ lucideUserMinus })],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="sm:max-w-md">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>Members</h3>
          <p hlmDialogDescription>
            Members can see this office's rooms and book them. Room managers also set up rooms and
            their facilities. Admins also manage members, the office's settings and everyone's
            bookings.
          </p>
        </hlm-dialog-header>

        <div class="flex max-h-[70vh] flex-col gap-4 overflow-y-auto py-2">
          @if (error(); as message) {
            <div hlmAlert variant="destructive">
              <p hlmAlertDescription>{{ message }}</p>
            </div>
          }
          @if (success(); as message) {
            <div hlmAlert>
              <p hlmAlertDescription>{{ message }}</p>
            </div>
          }

          @if (canManage()) {
            <app-share-invite-form
              [inviteHandler]="inviteHandler()"
              (success)="showSuccess($event)"
              (error)="error.set($event)"
              (escape)="close()"
            />
          }

          <ul class="flex flex-col gap-3">
            @for (member of members(); track member.id) {
              <li class="flex items-center gap-3">
                <app-user-avatar
                  [name]="member.name"
                  [photoURL]="member.photoURL"
                  size="medium"
                  [showTooltip]="false"
                />
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-2">
                    <span class="truncate text-sm font-medium">{{ member.name }}</span>
                    @if (member.role !== 'member' && roleChoices(member).length === 0) {
                      <span hlmBadge variant="secondary">{{ roleLabels[member.role] }}</span>
                    }
                  </div>
                  <p class="text-muted-foreground truncate text-xs">{{ member.email }}</p>
                </div>
                @let choices = roleChoices(member);
                @if (choices.length > 0) {
                  <select
                    hlmInput
                    class="h-8 w-36 shrink-0 py-0 text-sm"
                    [attr.aria-label]="'Role for ' + member.name"
                    [disabled]="busyIds().has(member.id)"
                    (change)="changeRole(member, $event)"
                  >
                    @for (choice of choices; track choice) {
                      <option [value]="choice" [selected]="member.role === choice">
                        {{ roleLabels[choice] }}
                      </option>
                    }
                  </select>
                }
                @if (busyIds().has(member.id)) {
                  <hlm-spinner class="size-4" />
                } @else {
                  @if (canRemove(member)) {
                    <button
                      hlmBtn
                      variant="ghost"
                      size="icon"
                      type="button"
                      [attr.aria-label]="'Remove ' + member.name + ' from the office'"
                      (click)="remove(member)"
                    >
                      <ng-icon name="lucideUserMinus" />
                    </button>
                  }
                }
              </li>
            }
          </ul>
        </div>

        <hlm-dialog-footer>
          <button hlmBtn variant="outline" type="button" (click)="close()">Done</button>
        </hlm-dialog-footer>
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class OfficeMembersDialog {
  readonly members = input.required<OfficeMember[]>();
  /** The signed-in user's role in the office. */
  readonly role = input.required<OfficeRole | null>();
  readonly currentUserId = input.required<string | null>();
  readonly inviteHandler = input.required<(email: string) => Promise<string>>();
  readonly removeHandler = input.required<(userId: string) => Promise<void>>();
  readonly setRoleHandler =
    input.required<(userId: string, role: AssignableRole) => Promise<void>>();

  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  protected readonly roleLabels = OFFICE_ROLE_LABELS;
  protected readonly canManage = computed(() => this.role() === 'owner' || this.role() === 'admin');
  /** Members with a change still running; each row waits only for its own. */
  protected readonly busyIds = signal<ReadonlySet<string>>(new Set());
  protected readonly error = signal<string | null>(null);
  protected readonly success = signal<string | null>(null);
  private successTimer: ReturnType<typeof setTimeout> | undefined;

  open(): void {
    this.error.set(null);
    this.success.set(null);
    this.dialog().open();
  }

  close(): void {
    this.dialog().close(undefined);
  }

  /** The roles you can give `member`: none for yourself, the owner, or an admin unless you're the owner. */
  protected roleChoices(member: OfficeMember): AssignableRole[] {
    if (member.id === this.currentUserId() || member.role === 'owner') return [];
    if (this.role() === 'owner') return ['admin', 'roomManager', 'member'];
    return this.role() === 'admin' && member.role !== 'admin' ? ['roomManager', 'member'] : [];
  }

  protected canRemove(member: OfficeMember): boolean {
    if (member.id === this.currentUserId()) return false;
    if (this.role() === 'owner') return member.role !== 'owner';
    return this.role() === 'admin' && member.role !== 'owner' && member.role !== 'admin';
  }

  protected changeRole(member: OfficeMember, event: Event): Promise<void> {
    const role = (event.target as HTMLSelectElement).value as AssignableRole;
    return this.run(member, () => this.setRoleHandler()(member.id, role));
  }

  protected remove(member: OfficeMember): Promise<void> {
    return this.run(member, () => this.removeHandler()(member.id));
  }

  protected showSuccess(message: string): void {
    this.error.set(null);
    this.success.set(message);
    clearTimeout(this.successTimer);
    this.successTimer = setTimeout(() => this.success.set(null), 3000);
  }

  private async run(member: OfficeMember, action: () => Promise<void>): Promise<void> {
    this.error.set(null);
    this.busyIds.update((ids) => new Set(ids).add(member.id));
    try {
      await action();
    } catch (err) {
      console.error('Member change failed:', err);
      this.error.set(`Couldn't update ${member.name}. Please try again.`);
    } finally {
      this.busyIds.update((ids) => {
        const next = new Set(ids);
        next.delete(member.id);
        return next;
      });
    }
  }
}
