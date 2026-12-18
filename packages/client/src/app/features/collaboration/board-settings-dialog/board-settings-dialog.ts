import { Component, computed, inject, input, linkedSignal, signal, viewChild } from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideCopy } from '@ng-icons/lucide';
import { HlmDialogImports, HlmDialog } from '@spartan-ng/helm/dialog';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmAlert, HlmAlertDescription } from '@spartan-ng/helm/alert';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { HlmSwitch } from '@spartan-ng/helm/switch';
import { AuthStore } from '../../../core/auth/auth.store';
import { OrganizationStore } from '../../../core/organization/organization.store';
import { BoardService } from '../../../core/services/board.service';
import { UserService } from '../../../core/services/user.service';
import { ShareInviteForm } from './share-invite-form/share-invite-form';
import { ShareCollaboratorList } from './share-collaborator-list/share-collaborator-list';
import { ArchivalListsField } from './archival-lists-field/archival-lists-field';
import type {
  BoardVisibility,
  Collaborator,
  List,
  Organization,
} from '../../../shared/types/board';
import { DialogBody } from '../../../shared/components/dialog-body/dialog-body';

/**
 * Per-board settings: sharing (invite-by-email + collaborator list) plus
 * archival-list configuration. Imperatively opened via `open()`, following the
 * same viewChild(HlmDialog) pattern as board-form-dialog. Injects
 * BoardService/UserService directly since the flows are self-contained. The
 * transient success banner uses a plain setTimeout for the 3s auto-dismiss.
 */
@Component({
  selector: 'app-board-settings-dialog',
  imports: [
    HlmDialogImports,
    HlmButton,
    HlmAlert,
    HlmAlertDescription,
    HlmFieldImports,
    HlmSelectImports,
    HlmSwitch,
    NgIcon,
    ShareInviteForm,
    ShareCollaboratorList,
    ArchivalListsField,
    DialogBody,
  ],
  providers: [provideIcons({ lucideCopy })],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="sm:max-w-md">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>Board settings</h3>
          <p hlmDialogDescription class="truncate">{{ boardTitle() }}</p>
        </hlm-dialog-header>

        <div appDialogBody class="flex flex-col gap-5 py-2">
          @if (error(); as errorMsg) {
            <div hlmAlert variant="destructive">
              <p hlmAlertDescription>{{ errorMsg }}</p>
            </div>
          }
          @if (success(); as successMsg) {
            <div hlmAlert>
              <p hlmAlertDescription>{{ successMsg }}</p>
            </div>
          }

          <section class="flex flex-col gap-3">
            <h4 class="text-sm font-medium">Sharing</h4>

            @if (!canManage()) {
              <p class="text-muted-foreground text-sm">
                You can open this board because it's open to everyone in
                {{ organization()?.name ?? 'its organization' }}. Its owner and the people it's
                shared with manage it.
              </p>
            } @else {
              @if (organization(); as org) {
                <div hlmField orientation="horizontal">
                  <hlm-switch
                    inputId="board-open-to-organization"
                    aria-describedby="board-open-to-organization-description"
                    [checked]="openToOrganization()"
                    [disabled]="savingVisibility()"
                    (checkedChange)="setOpenToOrganization($event)"
                  />
                  <div hlmFieldContent>
                    <label hlmFieldLabel for="board-open-to-organization">
                      Everyone in {{ org.name }} can open it
                    </label>
                    <p hlmFieldDescription id="board-open-to-organization-description">
                      @if (openToOrganization()) {
                        Anyone in {{ org.name }} can open this board, work on it and be given its
                        tasks.
                      } @else {
                        Only the people it's shared with can open it.
                      }
                    </p>
                  </div>
                </div>

                @if (addableMembers().length > 0) {
                  <div class="flex gap-2">
                    <label class="sr-only" for="board-share-member">
                      Someone from {{ org.name }} to share it with
                    </label>
                    <hlm-select
                      class="flex-1"
                      [value]="memberToAdd()"
                      [itemToString]="memberName"
                      (valueChange)="memberToAdd.set($event!)"
                    >
                      <hlm-select-trigger buttonId="board-share-member" class="w-full">
                        <hlm-select-value [placeholder]="'Someone from ' + org.name" />
                      </hlm-select-trigger>
                      <hlm-select-content *hlmSelectPortal>
                        @for (member of addableMembers(); track member.id) {
                          <hlm-select-item [value]="member.id">{{ member.name }}</hlm-select-item>
                        }
                      </hlm-select-content>
                    </hlm-select>
                    <button
                      hlmBtn
                      type="button"
                      [disabled]="!memberToAdd() || addingMember()"
                      (click)="addMember()"
                    >
                      Share
                    </button>
                  </div>
                }
              }

              <app-share-invite-form
                [inviteHandler]="inviteHandler"
                (success)="showTransientSuccess($event)"
                (error)="error.set($event)"
                (escape)="close()"
              />
            }

            <button hlmBtn variant="outline" type="button" (click)="copyLink()">
              <ng-icon name="lucideCopy" class="mr-2" />
              Copy board link
            </button>

            <app-share-collaborator-list
              [collaborators]="collaborators()"
              [canRemove]="canManage()"
              [removeHandler]="removeHandler"
              (error)="error.set($event)"
            />
          </section>

          @if (canManage()) {
            <section class="flex flex-col gap-2">
              <h4 class="text-sm font-medium">Archived lists</h4>
              <p class="text-muted-foreground text-xs">
                Dragging a task into one of these lists archives it, and choosing a list archives
                the tasks already in it. Archived tasks are hidden from the board (only a few recent
                ones show, faded) to keep large boards fast and cheap to load.
              </p>
              <app-archival-lists-field
                [lists]="lists()"
                [selectedListIds]="localArchivalListIds()"
                (selectedListIdsChange)="onArchivalListIdsChange($event)"
              />
            </section>
          }
        </div>

        <hlm-dialog-footer>
          <button hlmBtn variant="outline" type="button" (click)="close()">Done</button>
        </hlm-dialog-footer>
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class BoardSettingsDialog {
  private readonly authStore = inject(AuthStore);
  private readonly boardService = inject(BoardService);
  private readonly userService = inject(UserService);
  private readonly organizationStore = inject(OrganizationStore);

  readonly boardId = input.required<string>();
  readonly boardTitle = input.required<string>();
  /** The board's owner and the people it's shared with, as BoardStore's `people` lists them. */
  readonly collaborators = input.required<Collaborator[]>();
  readonly lists = input.required<List[]>();
  readonly archivalListIds = input<string[]>([]);
  readonly visibility = input<BoardVisibility>('private');
  /** The board's organization, while it's the one being worked in; null otherwise. */
  readonly organization = input<Organization | null>(null);
  /**
   * Whether the person is the board's owner or one it's shared with, who
   * manage it. Someone in its organization who opens it because it's open to
   * them doesn't.
   */
  readonly canManage = input(true);

  protected readonly openToOrganization = linkedSignal(() => this.visibility() === 'organization');
  protected readonly savingVisibility = signal(false);

  /** People in the board's organization it isn't shared with yet, by name. */
  protected readonly addableMembers = computed(() => {
    const onBoard = new Set(this.collaborators().map((person) => person.id));
    return this.organizationStore
      .members()
      .filter((member) => !onBoard.has(member.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  });
  protected readonly memberToAdd = linkedSignal<string | null>(() => {
    this.addableMembers();
    return null;
  });
  protected readonly addingMember = signal(false);

  /** The name of someone who can be added; nothing for someone no longer among them. */
  protected readonly memberName = (id: string): string =>
    this.addableMembers().find((member) => member.id === id)?.name ?? '';

  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  // Optimistic local copy so the multi-select updates instantly on change; it
  // resets from the input whenever the live board document echoes the save back.
  protected readonly localArchivalListIds = linkedSignal(() => this.archivalListIds());

  protected readonly error = signal<string | null>(null);
  protected readonly success = signal<string | null>(null);
  private successTimer: ReturnType<typeof setTimeout> | null = null;

  open(): void {
    this.error.set(null);
    this.success.set(null);
    this.dialog().open();
  }

  close(): void {
    this.dialog().close(undefined);
  }

  /**
   * Shares the board with whoever signed in to Board with the address. Someone
   * from outside the board's organization takes a role that may add people
   * from outside, as the rules require, and is marked external.
   */
  protected readonly inviteHandler = async (email: string): Promise<string> => {
    const userId = await this.userService.findUserIdByEmail(email);
    if (!userId) throw new Error(`No user found with email: ${email}`);
    const org = this.organization();
    const external = !!org && !this.organizationStore.memberIds().has(userId);
    if (external && !this.organizationStore.can('people.addExternal')) {
      throw new Error(
        `${email} isn't in ${org.name}, and your role can't add people from outside it.`,
      );
    }
    await this.boardService.shareBoard(this.boardId(), userId);
    return external
      ? `Shared with ${email}, from outside ${org.name}`
      : `Invitation sent to ${email}`;
  };

  protected async addMember(): Promise<void> {
    // The button is disabled until someone is chosen.
    const id = this.memberToAdd()!;
    const name = this.memberName(id);
    this.addingMember.set(true);
    try {
      await this.boardService.shareBoard(this.boardId(), id);
      this.memberToAdd.set(null);
      this.showTransientSuccess(`Shared with ${name}`);
    } catch {
      this.error.set(`Couldn't share the board with ${name}. Please try again.`);
    } finally {
      this.addingMember.set(false);
    }
  }

  protected async setOpenToOrganization(open: boolean): Promise<void> {
    this.openToOrganization.set(open);
    this.savingVisibility.set(true);
    try {
      await this.boardService.setVisibility(this.boardId(), open ? 'organization' : 'private');
    } catch {
      this.openToOrganization.set(!open);
      this.error.set("Couldn't change who can open the board. Please try again.");
    } finally {
      this.savingVisibility.set(false);
    }
  }

  protected readonly removeHandler = (userId: string): Promise<void> =>
    this.boardService.removeCollaborator(this.boardId(), userId);

  protected async onArchivalListIdsChange(listIds: string[]): Promise<void> {
    this.localArchivalListIds.set(listIds);
    try {
      await this.boardService.setArchivalLists(this.boardId(), listIds, {
        userId: this.authStore.user()?.uid,
        lists: this.lists(),
      });
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : 'Failed to update archived lists');
    }
  }

  protected copyLink(): void {
    navigator.clipboard.writeText(window.location.href).then(
      () => this.showTransientSuccess('Link copied to clipboard'),
      () => this.error.set('Could not copy link'),
    );
  }

  protected showTransientSuccess(message: string): void {
    this.error.set(null);
    this.success.set(message);
    if (this.successTimer) clearTimeout(this.successTimer);
    this.successTimer = setTimeout(() => this.success.set(null), 3000);
  }
}
