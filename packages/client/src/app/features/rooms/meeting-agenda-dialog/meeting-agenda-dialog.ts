import { Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { collection, orderBy, query, where } from 'firebase/firestore';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCheckboxImports } from '@spartan-ng/helm/checkbox';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmLabelImports } from '@spartan-ng/helm/label';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import { collectionSignal } from '../../../core/interop/signal-interop';
import { bookingErrorMessage } from '../../../core/services/rooms-booking.service';
import {
  MAX_AGENDA_TASKS,
  type AgendaInput,
  type Booking,
  type BookingAgenda,
  type List,
  type MeetingTask,
  type RoomPrivacy,
  type Task,
} from '../../../shared/types/board';
import { compareOrder } from '../../../shared/utils/ordering';
import { UserBoardsStore } from '../../boards/data/user-boards.store';
import { DialogBody } from '../../../shared/components/dialog-body/dialog-body';

type TaskGroup = { id: string; title: string; tasks: MeetingTask[] };

/**
 * Picks the Board tasks a meeting is about, from one board the person can
 * open. Opened with `open()` for a booking.
 */
@Component({
  selector: 'app-meeting-agenda-dialog',
  imports: [
    HlmDialogImports,
    HlmButton,
    HlmCheckboxImports,
    HlmFieldImports,
    HlmLabelImports,
    HlmSelectImports,
    HlmSkeleton,
    HlmSpinner,
    DialogBody,
  ],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="sm:max-w-lg">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>Agenda</h3>
          <p hlmDialogDescription>
            Pick the tasks this meeting is about. Everyone in the organization can see their titles.
          </p>
        </hlm-dialog-header>

        <form class="flex min-h-0 flex-col gap-4" (submit)="$event.preventDefault(); save(false)">
          <div appDialogBody class="flex flex-col gap-4 py-2">
            <div hlmField>
              <label hlmFieldLabel for="agenda-board">Board</label>
              <hlm-select
                [value]="boardId() ?? ''"
                [itemToString]="boardTitle"
                (valueChange)="chooseBoard($event!)"
              >
                <hlm-select-trigger buttonId="agenda-board" class="w-full">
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
              @if (groups(); as groups) {
                @if (groups.length === 0) {
                  <p class="text-muted-foreground text-sm">This board has no open tasks.</p>
                } @else {
                  <fieldset class="flex flex-col gap-3">
                    <legend class="mb-1 text-sm font-medium">
                      Tasks ({{ selected().length }} of {{ maxTasks }})
                    </legend>
                    @for (group of groups; track group.id) {
                      <div class="flex flex-col gap-1" role="group" [attr.aria-label]="group.title">
                        <p class="text-muted-foreground text-xs font-medium">{{ group.title }}</p>
                        @for (task of group.tasks; track task.taskId) {
                          <label hlmLabel class="items-start leading-snug font-normal">
                            <hlm-checkbox
                              class="mt-0.5"
                              [checked]="selected().includes(task.taskId)"
                              [disabled]="!selected().includes(task.taskId) && full()"
                              (checkedChange)="toggle(task.taskId)"
                            />
                            <span class="min-w-0 break-words">{{ task.title }}</span>
                          </label>
                        }
                      </div>
                    }
                  </fieldset>
                }
              } @else {
                <div class="flex flex-col gap-1" role="status" aria-label="Loading tasks">
                  <div class="mb-1 flex h-5 items-center" aria-hidden="true">
                    <hlm-skeleton class="h-3.5 w-24" />
                  </div>
                  @for (width of [70, 50, 85]; track $index) {
                    <div class="flex h-5 items-center gap-2" aria-hidden="true">
                      <hlm-skeleton class="size-4 shrink-0 rounded-[4px]" />
                      <hlm-skeleton class="h-3.5" [style.width.%]="width" />
                    </div>
                  }
                </div>
              }

              <label hlmLabel class="leading-snug">
                <hlm-checkbox
                  [checked]="showOnDisplay()"
                  (checkedChange)="showOnDisplay.set($event)"
                />
                Show the agenda on the room's door displays
              </label>
              @if (privacy() !== 'full') {
                <p class="text-muted-foreground text-sm">
                  This room's displays don't show meeting titles, so they won't show the agenda
                  either.
                </p>
              }
            }

            @if (error()) {
              <p class="text-destructive text-sm" role="alert">{{ error() }}</p>
            }
          </div>

          <hlm-dialog-footer>
            @if (hadAgenda()) {
              <button
                hlmBtn
                variant="ghost"
                type="button"
                class="sm:mr-auto"
                [disabled]="saving()"
                (click)="save(true)"
              >
                Remove agenda
              </button>
            }
            <button hlmBtn variant="outline" type="button" [disabled]="saving()" (click)="close()">
              Cancel
            </button>
            <button hlmBtn type="submit" [disabled]="!boardId() || saving()">
              @if (saving()) {
                <hlm-spinner class="size-4" />
              } @else {
                Save
              }
            </button>
          </hlm-dialog-footer>
        </form>
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class MeetingAgendaDialog {
  private readonly db = inject(FIRESTORE_DB);
  private readonly boardsStore = inject(UserBoardsStore);

  readonly saveHandler =
    input.required<(bookingId: string, agenda: AgendaInput | null) => Promise<unknown>>();

  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  protected readonly maxTasks = MAX_AGENDA_TASKS;
  protected readonly boards = this.boardsStore.boards;

  private bookingId = '';
  /** The agenda the meeting had when the dialog opened. */
  private readonly previous = signal<BookingAgenda | null>(null);
  protected readonly privacy = signal<RoomPrivacy>('organizer');
  protected readonly boardId = signal<string | null>(null);
  protected readonly selected = signal<string[]>([]);
  protected readonly showOnDisplay = signal(false);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly hadAgenda = computed(() => this.previous() !== null);
  protected readonly full = computed(() => this.selected().length >= MAX_AGENDA_TASKS);
  /** Counts openings, so a save from an earlier one can't close or fail this one. */
  private session = 0;

  private readonly lists = collectionSignal<List>(() => {
    const boardId = this.boardId();
    return boardId
      ? query(collection(this.db, 'boards', boardId, 'lists'), orderBy('order'))
      : null;
  });
  private readonly tasks = collectionSignal<Task>(() => {
    const boardId = this.boardId();
    return boardId
      ? query(collection(this.db, 'boards', boardId, 'tasks'), where('archive', '==', false))
      : null;
  });

  /**
   * The board's open tasks by list, then any on the agenda that have since
   * been archived or moved off it, so they can still be taken off.
   */
  protected readonly groups = computed<TaskGroup[] | undefined>(() => {
    const lists = this.lists();
    const tasks = this.tasks();
    if (!lists || !tasks) return undefined;
    const groups: TaskGroup[] = [...lists]
      .sort((a, b) => compareOrder(a.order, b.order))
      .map((list) => ({
        id: list.id,
        title: list.title,
        tasks: tasks
          .filter((task) => task.listId === list.id)
          .sort((a, b) => compareOrder(a.order, b.order))
          .map((task) => ({ taskId: task.id, title: task.title })),
      }))
      .filter((group) => group.tasks.length > 0);
    const open = new Set(tasks.map((task) => task.id));
    const previous = this.previous();
    const earlier = previous?.boardId === this.boardId() ? previous.items : [];
    const gone = earlier.filter((item) => !open.has(item.taskId));
    return gone.length > 0 ? [...groups, { id: '', title: 'No longer open', tasks: gone }] : groups;
  });

  open(booking: Booking, privacy: RoomPrivacy): void {
    this.bookingId = booking.id;
    this.previous.set(booking.agenda ?? null);
    this.privacy.set(privacy);
    this.boardId.set(booking.agenda?.boardId ?? null);
    this.selected.set(booking.agenda?.items.map((item) => item.taskId) ?? []);
    this.showOnDisplay.set(booking.agenda?.showOnDisplay ?? false);
    this.error.set(null);
    this.saving.set(false);
    this.session += 1;
    this.dialog().open();
  }

  close(): void {
    this.dialog().close(undefined);
  }

  /** `''` is "Choose a board". */
  protected chooseBoard(boardId: string): void {
    this.boardId.set(boardId || null);
    this.selected.set([]);
  }

  protected readonly boardTitle = (id: string): string =>
    this.boards().find((board) => board.id === id)?.title ?? '';

  protected toggle(taskId: string): void {
    this.selected.update((ids) =>
      ids.includes(taskId) ? ids.filter((id) => id !== taskId) : [...ids, taskId],
    );
  }

  /** Saves the picked tasks, or takes the agenda off the meeting when `remove` is set. */
  protected async save(remove: boolean): Promise<void> {
    // Saving needs a board: the button is disabled until there is one.
    const agenda = remove
      ? null
      : { boardId: this.boardId()!, taskIds: this.selected(), showOnDisplay: this.showOnDisplay() };
    const session = this.session;
    const current = () => session === this.session;
    this.error.set(null);
    this.saving.set(true);
    try {
      await this.saveHandler()(this.bookingId, agenda);
      if (current()) this.close();
    } catch (err) {
      if (current()) this.error.set(bookingErrorMessage(err));
    } finally {
      if (current()) this.saving.set(false);
    }
  }
}
