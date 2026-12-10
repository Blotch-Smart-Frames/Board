import { Component, computed, inject, input, linkedSignal, signal, viewChild } from '@angular/core';
import { collection, orderBy, query } from 'firebase/firestore';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import { collectionSignal } from '../../../core/interop/signal-interop';
import { bookingErrorMessage } from '../../../core/services/rooms-booking.service';
import {
  MAX_ACTION_ITEMS,
  type ActionItemsInput,
  type Booking,
  type List,
} from '../../../shared/types/board';
import { compareOrder } from '../../../shared/utils/ordering';
import { UserBoardsStore } from '../../boards/data/user-boards.store';

/**
 * Turns a meeting's action items into tasks on a board, one per line, at the
 * bottom of a list. Opened with `open()` for a booking.
 */
@Component({
  selector: 'app-action-items-dialog',
  imports: [HlmDialogImports, HlmButton, HlmFieldImports, HlmInput, HlmSpinner],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>Action items</h3>
          <p hlmDialogDescription>
            Each line becomes a task. Everyone in the office can see their titles on the meeting.
          </p>
        </hlm-dialog-header>

        <form class="flex flex-col gap-4 py-2" (submit)="$event.preventDefault(); save()">
          <div hlmField>
            <label hlmFieldLabel for="action-items-board">Board</label>
            <select hlmInput id="action-items-board" (change)="chooseBoard($event)">
              <option value="" [selected]="!boardId()">Choose a board</option>
              @for (board of boards(); track board.id) {
                <option [value]="board.id" [selected]="board.id === boardId()">
                  {{ board.title }}
                </option>
              }
            </select>
          </div>

          @if (boardId()) {
            @if (lists(); as lists) {
              @if (lists.length === 0) {
                <p class="text-muted-foreground text-sm">This board has no lists yet.</p>
              } @else {
                <div hlmField>
                  <label hlmFieldLabel for="action-items-list">List</label>
                  <select hlmInput id="action-items-list" (change)="chooseList($event)">
                    @for (list of lists; track list.id) {
                      <option [value]="list.id" [selected]="list.id === listId()">
                        {{ list.title }}
                      </option>
                    }
                  </select>
                </div>
              }
            } @else {
              <hlm-spinner class="size-5" />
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
          </div>

          @if (error()) {
            <p class="text-destructive text-sm" role="alert">{{ error() }}</p>
          }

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
  protected readonly ready = computed(
    () => !!this.listId() && this.titles().length > 0 && !this.tooMany(),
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

  protected chooseBoard(event: Event): void {
    this.boardId.set((event.target as HTMLSelectElement).value || null);
  }

  protected onText(event: Event): void {
    this.text.set((event.target as HTMLTextAreaElement).value);
  }

  protected chooseList(event: Event): void {
    this.listId.set((event.target as HTMLSelectElement).value);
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
