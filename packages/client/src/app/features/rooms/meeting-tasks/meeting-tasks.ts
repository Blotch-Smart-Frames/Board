import { Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { Booking } from '../../../shared/types/board';

/**
 * A meeting's agenda and action items, linking to their boards. Shows the
 * titles copied onto the booking, so people who can't open a board still see
 * what the meeting is about.
 */
@Component({
  selector: 'app-meeting-tasks',
  imports: [RouterLink],
  template: `
    @if (agenda(); as agenda) {
      <div class="mt-2">
        <p class="text-sm font-medium">
          Agenda ·
          <a
            class="text-primary underline-offset-4 hover:underline"
            [routerLink]="['/board', agenda.boardId]"
          >
            Open board
          </a>
        </p>
        <ol class="text-muted-foreground list-decimal pl-5 text-sm" aria-label="Agenda">
          @for (item of agenda.items; track item.taskId) {
            <li>{{ item.title }}</li>
          }
        </ol>
      </div>
    }
    @if (actionItems().length > 0) {
      <div class="mt-2">
        <p class="text-sm font-medium">Action items</p>
        <ul class="text-muted-foreground list-disc pl-5 text-sm" aria-label="Action items">
          @for (item of actionItems(); track item.taskId) {
            <li>
              <a class="underline-offset-4 hover:underline" [routerLink]="['/board', item.boardId]">
                {{ item.title }}
              </a>
            </li>
          }
        </ul>
      </div>
    }
  `,
})
export class MeetingTasks {
  readonly booking = input.required<Booking>();

  /** The agenda, when it has tasks: one that only names a board shows nothing. */
  protected readonly agenda = computed(() => {
    const agenda = this.booking().agenda;
    return agenda && agenda.items.length > 0 ? agenda : null;
  });
  protected readonly actionItems = computed(() => this.booking().actionItems ?? []);
}
