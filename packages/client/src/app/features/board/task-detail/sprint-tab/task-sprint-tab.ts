import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCalendarImports } from '@spartan-ng/helm/calendar';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmSwitch } from '@spartan-ng/helm/switch';
import { SprintManagement } from '../sprint/sprint-management';
import { BoardStore } from '../../data/board.store';
import { AuthStore } from '../../../../core/auth/auth.store';
import {
  CalendarAccessError,
  type CalendarAccessFailure,
} from '../../../../core/auth/auth.service';
import type { Task } from '../../../../shared/types/board';

/** What to say when Google didn't give calendar access. Closing Google's window needs no message. */
const CALENDAR_ACCESS_ERRORS: Record<Exclude<CalendarAccessFailure, 'cancelled'>, string> = {
  blocked: "Your browser blocked Google's window. Allow pop-ups for Board, then try again.",
  scopes:
    'Board needs to see and edit your calendar events to sync this task. Try again, and leave that box checked.',
  account:
    'Choose the Google account you signed in to Board with. Its calendar is the one Board syncs with.',
  error: "Couldn't connect to Google Calendar. Please try again.",
};

@Component({
  selector: 'app-task-sprint-tab',
  imports: [HlmButton, HlmCalendarImports, HlmFieldImports, HlmSwitch, SprintManagement],
  template: `
    <div hlmField>
      <div class="flex items-center justify-between">
        <span hlmFieldLabel>Start &amp; due date</span>
        @if (task().startDate || task().dueDate) {
          <button hlmBtn variant="ghost" size="sm" type="button" (click)="clearDates()">
            Clear
          </button>
        }
      </div>

      <div class="flex gap-2">
        <!-- /* v8 ignore start -- template listener wrappers on host-directive outputs @preserve */ -->
        <hlm-calendar-range
          class="mx-auto"
          [startDate]="startDate()"
          [endDate]="dueDate()"
          (startDateChange)="onStartDateChange($event)"
          (endDateChange)="onEndDateChange($event)"
        />
        <!-- /* v8 ignore stop -- @preserve */ -->

        <app-sprint-management
          class="flex-1"
          [boardId]="boardId()"
          [sprints]="sprints()"
          [configuredDurationDays]="store.board()?.sprintConfig?.durationDays"
          [selectedStartDate]="startDate()"
          [selectedEndDate]="dueDate()"
          (selectDates)="onSprintDatesSelected($event)"
        />
      </div>
    </div>

    <div hlmField orientation="horizontal">
      <hlm-switch
        inputId="task-calendar-sync"
        [checked]="calendarSync()"
        [disabled]="!task().dueDate || askingForAccess()"
        (checkedChange)="onCalendarSyncChange($event)"
      />
      <div hlmFieldContent>
        <label hlmFieldLabel for="task-calendar-sync">Sync with Google Calendar</label>
        @if (!task().dueDate) {
          <p hlmFieldDescription>Set a due date to enable calendar sync</p>
        }
      </div>
    </div>
  `,
})
export class TaskSprintTab {
  protected readonly store = inject(BoardStore);
  private readonly authStore = inject(AuthStore);

  readonly task = input.required<Task>();
  readonly boardId = input.required<string>();

  protected readonly startDate = computed(() => this.task().startDate?.toDate());
  protected readonly dueDate = computed(() => this.task().dueDate?.toDate());
  /* v8 ignore next -- defensive: sprints() is seeded to an array before this template reads it @preserve */
  protected readonly sprints = computed(() => this.store.sprints() ?? []);
  /** The switch: it can run ahead of the task while Google is asked for access, and go back if access isn't given. */
  protected readonly calendarSync = linkedSignal(() => this.task().calendarSyncEnabled);
  /** Google's window is open beside Board, so the switch waits for it rather than take another change. */
  protected readonly askingForAccess = signal(false);

  protected onStartDateChange(date: Date | undefined): void {
    const task = this.task();
    const current = task.startDate?.toDate().getTime();
    if (date?.getTime() !== current) {
      this.store.updateTask(task.id, { startDate: date ?? null });
    }
  }

  protected onEndDateChange(date: Date | undefined): void {
    const task = this.task();
    const current = task.dueDate?.toDate().getTime();
    if (date?.getTime() !== current) {
      this.store.updateTask(task.id, { dueDate: date ?? null });
    }
  }

  protected clearDates(): void {
    this.store.updateTask(this.task().id, { startDate: null, dueDate: null });
  }

  protected onSprintDatesSelected({
    startDate,
    endDate,
  }: {
    startDate: Date;
    endDate: Date;
  }): void {
    this.store.updateTask(this.task().id, { startDate, dueDate: endDate });
  }

  protected async onCalendarSyncChange(enabled: boolean): Promise<void> {
    const task = this.task();
    this.calendarSync.set(enabled);
    // Turning sync on adds an event, and turning it off deletes one. Both need
    // calendar access, which sign-in doesn't ask for, so ask now: from the
    // click, since browsers block popups that don't follow one.
    if ((enabled || task.calendarEventId) && !this.authStore.hasCalendarAccess()) {
      this.askingForAccess.set(true);
      try {
        await this.authStore.requestCalendarAccess();
      } catch (error) {
        // The task as it is now: a teammate may have changed it while Google's window was open.
        this.calendarSync.set(this.task().calendarSyncEnabled);
        const reason = error instanceof CalendarAccessError ? error.reason : 'error';
        if (reason !== 'cancelled') toast.error(CALENDAR_ACCESS_ERRORS[reason]);
        return;
      } finally {
        this.askingForAccess.set(false);
      }
    }
    this.store.updateTask(task.id, { calendarSyncEnabled: enabled });
  }
}
