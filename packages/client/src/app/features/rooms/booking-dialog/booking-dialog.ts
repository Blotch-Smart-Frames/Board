import { Component, computed, input, signal, viewChild } from '@angular/core';
import { FormField, form, maxLength, submit, validate } from '@angular/forms/signals';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { bookingErrorMessage } from '../../../core/services/rooms-booking.service';
import { HoldToConfirm } from '../../../shared/components/hold-to-confirm/hold-to-confirm';
import { MarkdownEditor } from '../../../shared/components/markdown-editor/markdown-editor';
import {
  MAX_BOOKING_DESCRIPTION_LENGTH,
  MAX_BOOKING_MINUTES,
  type AttendeeInput,
  type BookingAttendee,
} from '../../../shared/types/board';
import { DialogBody } from '../../../shared/components/dialog-body/dialog-body';
import { AttendeePicker } from '../attendee-picker/attendee-picker';
import { BookingWhen } from '../booking-when/booking-when';
import {
  attendeeChoices,
  attendeeInputs,
  samePeople,
  type AttendeeChoice,
} from '../data/attendees';

/**
 * What the dialog hands its `saveHandler`: a new booking, or a change to the
 * one being edited when there's a `bookingId`. Times are epoch milliseconds.
 * An edit carries a description and attendees only when they changed.
 */
export type BookingRequest = {
  title: string;
  start: number;
  end: number;
  description?: string;
  attendees?: AttendeeInput[];
  bookingId?: string;
};

/** A booking being edited, with its times in epoch milliseconds. */
export type BookingEdit = {
  bookingId: string;
  title: string;
  start: number;
  end: number;
  description?: string;
  attendees?: BookingAttendee[];
  /** It's under way, so only its end can change. */
  startLocked: boolean;
  /** It hasn't started, so it can be called off. */
  canCancel: boolean;
};

/** A time to book, in epoch milliseconds. */
export type BookingSlot = { start: number; end: number };

type BookingFormModel = {
  title: string;
  start: number;
  end: number;
  description: string;
  attendees: AttendeeChoice[];
};

const MINUTE = 60_000;

/**
 * Books a room, or edits a booking: what it's for, when, who's coming and
 * what it's about. The times are wall-clock times in the office's zone,
 * which is shown, so someone booking from another country gets the slot they
 * mean. Times are held as instants, so a time left as it was keeps the
 * booking's own: a walk-up meeting starts mid-minute, and around the clocks
 * going back a wall time can name either of two instants.
 */
@Component({
  selector: 'app-booking-dialog',
  imports: [
    HlmDialogImports,
    HlmButton,
    HlmFieldImports,
    HlmInput,
    HlmSpinner,
    FormField,
    HoldToConfirm,
    DialogBody,
    BookingWhen,
    AttendeePicker,
    MarkdownEditor,
  ],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="sm:max-w-lg">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>{{ editing() ? 'Edit booking' : 'Book ' + roomName() }}</h3>
          <p hlmDialogDescription>Times are in {{ timeZone() }}.</p>
        </hlm-dialog-header>

        <form class="flex min-h-0 flex-col gap-4" (submit)="$event.preventDefault(); save()">
          <div appDialogBody class="flex flex-col gap-5 py-2">
            <div hlmField>
              <label hlmFieldLabel for="booking-title">What's it for?</label>
              <input
                hlmInput
                id="booking-title"
                placeholder="e.g. Sprint planning"
                [formField]="bookingForm.title"
              />
            </div>

            <div hlmField role="group" aria-labelledby="booking-when-label">
              <span hlmFieldLabel id="booking-when-label">When</span>
              <app-booking-when
                class="-mx-2"
                idPrefix="booking-"
                [start]="model().start"
                [end]="model().end"
                [timeZone]="timeZone()"
                [now]="now()"
                [startLocked]="!!editing()?.startLocked"
                (startChange)="bookingForm.start().value.set($event)"
                (endChange)="bookingForm.end().value.set($event)"
              />
              @for (err of bookingForm.end().errors(); track err.kind) {
                <hlm-field-error forceShow>{{ err.message }}</hlm-field-error>
              }
              @if (editing()?.startLocked) {
                <p class="text-muted-foreground text-sm">
                  This meeting has started, so only its end can change.
                </p>
              }
            </div>

            <div hlmField>
              <label hlmFieldLabel for="booking-attendees">Attendees</label>
              <app-attendee-picker
                inputId="booking-attendees"
                [people]="people()"
                [allowGuests]="allowGuests()"
                [value]="model().attendees"
                (valueChange)="bookingForm.attendees().value.set($event)"
              />
            </div>

            <div hlmField>
              <span hlmFieldLabel>Description</span>
              <app-markdown-editor
                ariaLabel="Description"
                placeholder="Agenda, notes or links. Markdown works."
                [minHeight]="96"
                [value]="model().description"
                (valueChange)="bookingForm.description().value.set($event)"
              />
              @for (err of bookingForm.description().errors(); track err.kind) {
                <hlm-field-error forceShow>{{ err.message }}</hlm-field-error>
              }
            </div>

            @if (error()) {
              <p class="text-destructive text-sm" role="alert">{{ error() }}</p>
            }
          </div>

          <hlm-dialog-footer>
            @if (editing()?.canCancel && cancelHandler()) {
              <button
                hlmBtn
                variant="outline"
                type="button"
                class="relative isolate overflow-hidden sm:mr-auto"
                [disabled]="saving() || cancelling()"
                appHoldToConfirm
                (confirmed)="cancelBooking()"
              >
                <span
                  class="hold-to-confirm-fill bg-destructive/25 dark:bg-destructive/35 absolute inset-0 -z-10"
                  aria-hidden="true"
                ></span>
                Hold to cancel booking
              </button>
            }
            <button hlmBtn variant="outline" type="button" [disabled]="saving()" (click)="close()">
              {{ editing() ? 'Close' : 'Cancel' }}
            </button>
            <button hlmBtn type="submit" [disabled]="bookingForm().invalid() || saving()">
              @if (saving()) {
                <hlm-spinner class="size-4" />
              } @else {
                {{ editing() ? 'Save' : 'Book' }}
              }
            </button>
          </hlm-dialog-footer>
        </form>
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class BookingDialog {
  readonly roomName = input('room');
  readonly timeZone = input.required<string>();
  /** Epoch milliseconds now: start times before it are greyed out. */
  readonly now = input.required<number>();
  /** The people in the office's organization, to pick attendees from. */
  readonly people = input<readonly AttendeeChoice[]>([]);
  /** Whether the person booking may ask people from outside the organization. */
  readonly allowGuests = input(true);
  readonly saveHandler = input.required<(booking: BookingRequest) => Promise<unknown>>();
  /** Calls off the booking being edited. Without one, there's no way to from here. */
  readonly cancelHandler = input<(bookingId: string) => Promise<unknown>>();

  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  /** The booking being edited, or null when making a new one. */
  protected readonly editing = signal<BookingEdit | null>(null);
  protected readonly model = signal<BookingFormModel>({
    title: '',
    start: 0,
    end: 0,
    description: '',
    attendees: [],
  });

  protected readonly bookingForm = form(this.model, (path) => {
    // Sets the input's maxlength, so the title can't get too long to save.
    maxLength(path.title, 120);
    maxLength(path.description, MAX_BOOKING_DESCRIPTION_LENGTH, {
      message: `Keep the description under ${MAX_BOOKING_DESCRIPTION_LENGTH.toLocaleString('en-US')} characters`,
    });
    validate(path.end, () => {
      const { start, end } = this.model();
      if (end <= start) return { kind: 'order', message: 'The meeting must end after it starts' };
      if (end - start > MAX_BOOKING_MINUTES * MINUTE) {
        return {
          kind: 'length',
          message: `A booking can be at most ${MAX_BOOKING_MINUTES / 60} hours long`,
        };
      }
      return null;
    });
  });
  /**
   * The form's own submitting state, not one reset on reopening: while an earlier
   * booking is still being made, `submit()` ignores another, so Book waits for it.
   */
  protected readonly saving = computed(() => this.bookingForm().submitting());
  protected readonly error = signal<string | null>(null);
  protected readonly cancelling = signal(false);
  /**
   * Counts openings. The dialog can be closed and reopened while a booking is
   * still being made, and that one must not close or show its error in the new one.
   */
  private session = 0;

  open(slot: BookingSlot): void {
    this.show(null, { title: '', description: '', attendees: [], ...slot });
  }

  /** Opens on an existing booking, to change its details and times. */
  edit(booking: BookingEdit): void {
    this.show(booking, {
      title: booking.title,
      start: booking.start,
      end: booking.end,
      description: booking.description ?? '',
      attendees: attendeeChoices(booking.attendees),
    });
  }

  private show(editing: BookingEdit | null, model: BookingFormModel): void {
    this.editing.set(editing);
    this.model.set(model);
    this.error.set(null);
    this.cancelling.set(false);
    this.session += 1;
    this.dialog().open();
  }

  close(): void {
    this.dialog().close(undefined);
  }

  protected async save(): Promise<void> {
    await submit(this.bookingForm, async () => {
      const session = this.session;
      const current = () => session === this.session;
      this.error.set(null);
      try {
        await this.saveHandler()(this.request());
        if (current()) this.dialog().close(undefined);
      } catch (err) {
        if (current()) this.error.set(bookingErrorMessage(err));
      }
    });
  }

  /**
   * The booking to save. An edit sends a description or attendees only when
   * they changed: someone who has since left the office can't be asked
   * again, but stays on a meeting whose list nobody touched.
   */
  private request(): BookingRequest {
    const { title, start, end, description, attendees } = this.model();
    const request: BookingRequest = { title: title.trim(), start, end };
    const editing = this.editing();
    if (!editing) {
      if (description.trim()) request.description = description;
      if (attendees.length > 0) request.attendees = attendeeInputs(attendees);
      return request;
    }
    request.bookingId = editing.bookingId;
    if (description.trim() !== (editing.description ?? '').trim()) {
      request.description = description;
    }
    if (!samePeople(attendees, attendeeChoices(editing.attendees))) {
      request.attendees = attendeeInputs(attendees);
    }
    return request;
  }

  protected async cancelBooking(): Promise<void> {
    const session = this.session;
    const current = () => session === this.session;
    this.cancelling.set(true);
    this.error.set(null);
    try {
      await this.cancelHandler()!(this.editing()!.bookingId);
      if (current()) this.dialog().close(undefined);
    } catch (err) {
      if (current()) this.error.set(bookingErrorMessage(err));
    } finally {
      if (current()) this.cancelling.set(false);
    }
  }
}
