import { Component, computed, inject, input, linkedSignal, signal, viewChild } from '@angular/core';
import { collection, orderBy, query } from 'firebase/firestore';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import { collectionSignal } from '../../../core/interop/signal-interop';
import { bookingErrorMessage } from '../../../core/services/rooms-booking.service';
import {
  MAX_ACTION_ITEMS,
  MAX_TASK_TITLE_LENGTH,
  type ActionItemsInput,
  type Booking,
  type List,
} from '../../../shared/types/board';
import { compareOrder } from '../../../shared/utils/ordering';
import { UserBoardsStore } from '../../boards/data/user-boards.store';
import { DialogBody } from '../../../shared/components/dialog-body/dialog-body';

/**
 * Turns a meeting's action items into tasks on a board, one per line, at the
 * bottom of a list. Opened with `open()` for a booking.
 */
@Component({
  selector: 'app-action-items-dialog',
  imports: [
    HlmDialogImports,
    HlmButton,
    HlmFieldImports,
    HlmInput,
    HlmSelectImports,
    HlmSkeleton,
    HlmSpinner,
    DialogBody,
  ],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="sm:max-w-md">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>Action items</h3>
          <p hlmDialogDescription>
            Each line becomes a task. Everyone in the organization can see their titles on the
            meeting.
          </p>
        </hlm-dialog-header>

        <form class="flex min-h-0 flex-col gap-4" (submit)="$event.preventDefault(); save()">
          <div appDialogBody class="flex flex-col gap-4 py-2">
            <div hlmField>
              <label hlmFieldLabel for="action-items-board">Board</label>
              <hlm-select
                [value]="boardId() ?? ''"
                [itemToString]="boardTitle"
                (valueChange)="chooseBoard($event!)"
              >
                <hlm-select-trigger buttonId="action-items-board" class="w-full">
                  <hlm-select-value placeholder="Choose a board" />
                </hlm-select-trigger>
                <hlm-select-content *hlmSelectPortal>
                  <hlm-select-item value="">Choose a board</hlm-select-item>
                  @for (board of boards(); track board.id) {
                    <hlm-select-item [value]="board.id">{{ board.title }}</hlm-select-item>
                  }
                </hlm-select-content>
              </hlm-select>
            </div>

            @if (boardId()) {
              @if (lists(); as lists) {
                @if (lists.length === 0) {
                  <p class="text-muted-foreground text-sm">This board has no lists yet.</p>
                } @else {
                  <div hlmField>
                    <label hlmFieldLabel for="action-items-list">List</label>
                    <hlm-select
                      [value]="listId()"
                      [itemToString]="listTitle"
                      (valueChange)="listId.set($event!)"
                    >
                      <hlm-select-trigger buttonId="action-items-list" class="w-full">
                        <hlm-select-value />
                      </hlm-select-trigger>
                      <hlm-select-content *hlmSelectPortal>
                        @for (list of lists; track list.id) {
                          <hlm-select-item [value]="list.id">{{ list.title }}</hlm-select-item>
                        }
                      </hlm-select-content>
                    </hlm-select>
                  </div>
                }
              } @else {
                <div class="flex flex-col gap-2" role="status" aria-label="Loading lists">
                  <span class="text-sm leading-snug font-medium" aria-hidden="true">List</span>
                  <hlm-skeleton class="h-8 rounded-lg" aria-hidden="true" />
                </div>
              }
            }

            <div hlmField>
              <label hlmFieldLabel for="action-items-text">Action items</label>
              <textarea
                hlmInput
                id="action-items-text"
                class="min-h-28"
                placeholder="One per line"
                [value]="text()"
                (input)="onText($event)"
              ></textarea>
              @if (tooMany()) {
                <hlm-field-error forceShow>
                  A meeting can have at most {{ maxItems }} action items.
                </hlm-field-error>
              }
              @if (tooLong()) {
                <hlm-field-error forceShow>
                  Keep each action item to {{ maxTitleLength }} characters: it becomes a task's
                  title.
                </hlm-field-error>
              }
            </div>

            @if (error()) {
              <p class="text-destructive text-sm" role="alert">{{ error() }}</p>
            }
          </div>

          <hlm-dialog-footer>
            <button hlmBtn variant="outline" type="button" [disabled]="saving()" (click)="close()">
              Cancel
            </button>
            <button hlmBtn type="submit" [disabled]="!ready() || saving()">
              @if (saving()) {
                <hlm-spinner class="size-4" />
              } @else {
                Add {{ titles().length === 1 ? 'task' : 'tasks' }}
              }
            </button>
          </hlm-dialog-footer>
        </form>
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class ActionItemsDialog {
  private readonly db = inject(FIRESTORE_DB);
  private readonly boardsStore = inject(UserBoardsStore);

  readonly saveHandler =
    input.required<(bookingId: string, items: ActionItemsInput) => Promise<unknown>>();

  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  protected readonly maxItems = MAX_ACTION_ITEMS;
  protected readonly maxTitleLength = MAX_TASK_TITLE_LENGTH;
  protected readonly boards = this.boardsStore.boards;

  private bookingId = '';
  /** How many action items the meeting already has. */
  private readonly existing = signal(0);
  protected readonly boardId = signal<string | null>(null);
  protected readonly text = signal('');
  /**
   * A save still on its way. It outlasts closing and reopening the dialog, so
   * the same items can't be sent twice while the first request is pending.
   */
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  /** Counts openings, so a save from an earlier one can't close or fail this one. */
  private session = 0;

  private readonly boardLists = collectionSignal<List>(() => {
    const boardId = this.boardId();
    return boardId
      ? query(collection(this.db, 'boards', boardId, 'lists'), orderBy('order'))
      : null;
  });
  protected readonly lists = computed(() =>
    this.boardLists()
      ? [...this.boardLists()!].sort((a, b) => compareOrder(a.order, b.order))
      : undefined,
  );

  /**
   * The list picked, or else the board's first list that isn't an archive. A
   * pick holds while its list is still on the board, so lists being renamed,
   * moved or added meanwhile don't send the tasks somewhere else.
   */
  protected readonly listId = linkedSignal<
    { lists: List[]; archival: string[] | undefined },
    string | null
  >({
    source: () => ({
      lists: this.lists() ?? [],
      archival: this.boards().find((board) => board.id === this.boardId())?.archivalListIds,
    }),
    computation: ({ lists, archival }, previous) => {
      if (lists.some((list) => list.id === previous?.value)) return previous!.value;
      return (lists.find((list) => !archival?.includes(list.id)) ?? lists[0])?.id ?? null;
    },
  });

  protected readonly titles = computed(() =>
    this.text()
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
  );
  protected readonly tooMany = computed(
    () => this.existing() + this.titles().length > MAX_ACTION_ITEMS,
  );
  /** Each line becomes a task's title, so it's held to a title's length. */
  protected readonly tooLong = computed(() =>
    this.titles().some((title) => title.length > MAX_TASK_TITLE_LENGTH),
  );
  protected readonly ready = computed(
    () => !!this.listId() && this.titles().length > 0 && !this.tooMany() && !this.tooLong(),
  );

  open(booking: Booking): void {
    this.bookingId = booking.id;
    this.existing.set(booking.actionItems?.length ?? 0);
    this.boardId.set(booking.agenda?.boardId ?? null);
    this.text.set('');
    this.error.set(null);
    this.session += 1;
    this.dialog().open();
  }

  close(): void {
    this.dialog().close(undefined);
  }

  /** `''` is "Choose a board". */
  protected chooseBoard(boardId: string): void {
    this.boardId.set(boardId || null);
  }

  protected readonly boardTitle = (id: string): string =>
    this.boards().find((board) => board.id === id)?.title ?? '';
  // The list picker only shows once the lists have loaded, and only holds one of them.
  protected readonly listTitle = (id: string): string =>
    this.lists()!.find((list) => list.id === id)!.title;

  protected onText(event: Event): void {
    this.text.set((event.target as HTMLTextAreaElement).value);
  }

  protected async save(): Promise<void> {
    // Only reachable once `ready()`: a board, a list and some lines.
    const items = { boardId: this.boardId(), list: this.listId(), titles: this.titles() };
    const session = this.session;
    const current = () => session === this.session;
    this.error.set(null);
    this.saving.set(true);
    try {
      await this.saveHandler()(this.bookingId, items);
      if (current()) this.close();
    } catch (err) {
      if (current()) this.error.set(bookingErrorMessage(err));
    } finally {
      this.saving.set(false);
    }
  }
}
