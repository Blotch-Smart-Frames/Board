import { Component, signal, viewChild } from '@angular/core';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import type { Booking } from '../../../shared/types/board';
import { MeetingTasks } from '../meeting-tasks/meeting-tasks';
import { DialogBody } from '../../../shared/components/dialog-body/dialog-body';

/** A booking, and when it is, worded for the person looking. */
export type BookingDetails = { booking: Booking; when: string };

type Shown = {
  booking: Booking;
  title: string;
  when: string;
  organizer: string;
  note: string | null;
};

/** A booking someone can see but not change: who has the room, and when. */
@Component({
  selector: 'app-booking-details-dialog',
  imports: [HlmDialogImports, HlmButton, MeetingTasks, DialogBody],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="sm:max-w-sm">
        <!-- Only ever drawn once open() has set it. -->
        @let details = shown()!;
        <hlm-dialog-header>
          <h3 hlmDialogTitle>{{ details.title }}</h3>
          <p hlmDialogDescription>{{ details.when }}</p>
        </hlm-dialog-header>
        <div appDialogBody class="flex flex-col gap-2 py-2 text-sm">
          <p>{{ details.organizer }}</p>
          @if (details.note) {
            <p class="text-muted-foreground">{{ details.note }}</p>
          }
          <app-meeting-tasks class="empty:hidden" [booking]="details.booking" />
        </div>
        <hlm-dialog-footer>
          <button hlmBtn variant="outline" type="button" (click)="close()">Close</button>
        </hlm-dialog-footer>
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class BookingDetailsDialog {
  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  protected readonly shown = signal<Shown | null>(null);

  open({ booking, when }: BookingDetails): void {
    // A meeting from Google Calendar is changed there, not here.
    const google = booking.source === 'google';
    this.shown.set({
      booking,
      title: booking.title || 'Untitled meeting',
      when,
      organizer: `Booked by ${booking.organizer.name}${google ? ' in Google Calendar' : ''}`,
      note:
        booking.status === 'ended'
          ? 'Ended early.'
          : google
            ? 'Change it in Google Calendar.'
            : null,
    });
    this.dialog().open();
  }

  close(): void {
    this.dialog().close(undefined);
  }
}
