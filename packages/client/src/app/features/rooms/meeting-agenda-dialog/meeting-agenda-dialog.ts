import { Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { collection, orderBy, query, where } from 'firebase/firestore';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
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

type TaskGroup = { id: string; title: string; tasks: MeetingTask[] };

/**
 * Picks the Board tasks a meeting is about, from one board the person can
 * open. Opened with `open()` for a booking.
 */
@Component({
  selector: 'app-meeting-agenda-dialog',
  imports: [HlmDialogImports, HlmButton, HlmFieldImports, HlmInput, HlmSpinner],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>Agenda</h3>
          <p hlmDialogDescription>
            Pick the tasks this meeting is about. Everyone in the office can see their titles.
          </p>
        </hlm-dialog-header>

        <form class="flex flex-col gap-4 py-2" (submit)="$event.preventDefault(); save(false)">
          <div hlmField>
            <label hlmFieldLabel for="agenda-board">Board</label>
            <select hlmInput id="agenda-board" (change)="chooseBoard($event)">
              <option value="" [selected]="!boardId()">Choose a board</option>
              @for (board of boards(); track board.id) {
                <option [value]="board.id" [selected]="board.id === boardId()">
                  {{ board.title }}
                </option>
              }
            </select>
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
                        <label class="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            class="accent-primary size-4 shrink-0"
                            [checked]="selected().includes(task.taskId)"
                            [disabled]="!selected().includes(task.taskId) && full()"
                            (change)="toggle(task.taskId)"
                          />
                          <span class="min-w-0 break-words">{{ task.title }}</span>
                        </label>
                      }
                    </div>
                  }
                </fieldset>
              }
            } @else {
              <hlm-spinner class="size-5" />
            }

            <label class="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                class="accent-primary size-4"
                [checked]="showOnDisplay()"
                (change)="showOnDisplay.set(!showOnDisplay())"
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

  protected chooseBoard(event: Event): void {
    this.boardId.set((event.target as HTMLSelectElement).value || null);
    this.selected.set([]);
  }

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
