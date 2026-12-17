import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideLayoutDashboard } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmEmptyImports } from '@spartan-ng/helm/empty';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { BoardStore } from '../../features/board/data/board.store';
import { BoardsSidebar, type ViewMode } from '../../features/boards/boards-sidebar/boards-sidebar';
import { UserBoardsStore } from '../../features/boards/data/user-boards.store';
import { BoardColumnsSkeleton } from '../../features/board/board-columns-skeleton/board-columns-skeleton';
import { KanbanBoard } from '../../features/board/kanban-board/kanban-board';
import { TimelineView } from '../../features/timeline/timeline-view/timeline-view';
import { BackgroundImageUpload } from '../../features/board/background-image-upload/background-image-upload';
import { BoardSettingsDialog } from '../../features/collaboration/board-settings-dialog/board-settings-dialog';
import { LoadError } from '../../shared/components/load-error/load-error';

@Component({
  selector: 'app-board-workspace',
  providers: [BoardStore, provideIcons({ lucideLayoutDashboard })],
  imports: [
    RouterLink,
    NgIcon,
    HlmButton,
    HlmEmptyImports,
    HlmSpinner,
    BoardColumnsSkeleton,
    BoardsSidebar,
    KanbanBoard,
    TimelineView,
    BackgroundImageUpload,
    BoardSettingsDialog,
    LoadError,
  ],
  template: `
    <div class="flex h-full overflow-hidden">
      <app-boards-sidebar
        [boardTitle]="boardTitle()"
        [showSettings]="boardOpen()"
        [viewMode]="boardOpen() ? viewMode() : undefined"
        (viewModeChange)="viewMode.set($event)"
        (settings)="openSettings()"
      />

      <main class="flex-1 overflow-hidden">
        @if (!store.boardId()) {
          <div class="flex h-full items-center justify-center p-4">
            <hlm-empty class="w-96">
              <hlm-empty-header>
                <hlm-empty-media variant="icon">
                  <ng-icon name="lucideLayoutDashboard" />
                </hlm-empty-media>
                <div hlmEmptyTitle>No board selected</div>
                <div hlmEmptyDescription>
                  Select a board from the sidebar or create a new one to get started.
                </div>
              </hlm-empty-header>
            </hlm-empty>
          </div>
        } @else if (store.loadError()) {
          <div class="flex h-full items-center justify-center p-4">
            <app-load-error
              class="w-96"
              title="Couldn't load this board"
              (retry)="store.retryLoad()"
            />
          </div>
        } @else if (store.isLoading()) {
          @if (viewMode() === 'kanban') {
            <app-board-columns-skeleton class="h-full" [filters]="true" />
          } @else {
            <div class="flex h-full items-center justify-center">
              <hlm-spinner class="size-6" />
            </div>
          }
        } @else if (!store.board()) {
          <div class="flex h-full flex-col items-center justify-center gap-2 text-center">
            <h2 class="text-xl font-medium">Board not found</h2>
            <p class="text-muted-foreground">
              You don't have access to this board, or it doesn't exist.
            </p>
            <a hlmBtn variant="outline" routerLink="/" class="mt-1">Go to boards</a>
          </div>
        } @else if (viewMode() === 'kanban') {
          <app-kanban-board />
        } @else {
          <app-timeline-view />
        }
      </main>
    </div>

    @if (store.board(); as board) {
      <app-background-image-upload
        [boardId]="store.boardId()!"
        [hasBackground]="!!board.backgroundImageUrl"
      />

      <app-board-settings-dialog
        #settingsDialog
        [boardId]="store.boardId()!"
        [boardTitle]="board.title"
        [collaborators]="store.people()"
        [lists]="store.lists() ?? []"
        [archivalListIds]="board.archivalListIds ?? []"
        [visibility]="board.visibility ?? 'private'"
        [organization]="store.organization()"
        [canManage]="store.isOnBoard()"
      />
    }
  `,
})
export class BoardWorkspace {
  protected readonly store = inject(BoardStore);
  private readonly userBoards = inject(UserBoardsStore);

  /**
   * A board is open or loading. The sidebar keeps its view switch and settings
   * button while you move from one board to the next: hiding them while the
   * next board loads moved the board list up and back down.
   */
  protected readonly boardOpen = computed(() => !!this.store.board() || this.store.isLoading());

  /** The open board's title, from the sidebar's list until the board itself has loaded. */
  protected readonly boardTitle = computed(() => {
    const boardId = this.store.boardId();
    return (
      this.store.board()?.title ?? this.userBoards.boards().find(({ id }) => id === boardId)?.title
    );
  });

  protected readonly viewMode = signal<ViewMode>('kanban');

  private readonly settingsDialog = viewChild<BoardSettingsDialog>('settingsDialog');

  protected openSettings(): void {
    this.settingsDialog()?.open();
  }
}
