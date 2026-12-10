import { Component, LOCALE_ID, computed, inject, input, signal, viewChild } from '@angular/core';
import {
  FormField,
  disabled,
  form,
  maxLength,
  required,
  submit,
  validate,
} from '@angular/forms/signals';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDatePickerImports } from '@spartan-ng/helm/date-picker';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { bookingErrorMessage } from '../../../core/services/rooms-booking.service';
import { HoldToConfirm } from '../../../shared/components/hold-to-confirm/hold-to-confirm';
import {
  MAX_BOOKING_MINUTES,
  addDays,
  dayKeyAt,
  zonedTimeToUtc,
} from '../../../shared/types/board';
import { slotDraft, type BookingSlotDraft } from '../data/room-time';
import { DialogBody } from '../../../shared/components/dialog-body/dialog-body';
import { parseDateInput, toDateInputValue } from '../../../shared/utils/date-input';

/**
 * What the dialog hands its `saveHandler`: a new booking, or a change to the
 * one being edited when there's a `bookingId`. Times are epoch milliseconds.
 */
export type BookingRequest = { title: string; start: number; end: number; bookingId?: string };

/** A booking being edited, with its times in epoch milliseconds. */
export type BookingEdit = {
  bookingId: string;
  title: string;
  start: number;
  end: number;
  /** It's under way, so only its end can change. */
  startLocked: boolean;
  /** It hasn't started, so it can be called off. */
  canCancel: boolean;
};

type BookingFormModel = BookingSlotDraft & { title: string };

/**
 * Books a room, or edits a booking. The times are wall-clock times in the
 * office's zone, which is shown, so someone booking from another country gets
 * the slot they mean.
 */
@Component({
  selector: 'app-booking-dialog',
  imports: [
    HlmDialogImports,
    HlmButton,
    HlmDatePickerImports,
    HlmFieldImports,
    HlmInput,
    HlmSpinner,
    FormField,
    HoldToConfirm,
    DialogBody,
  ],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="sm:max-w-sm">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>{{ editing() ? 'Edit booking' : 'Book ' + roomName() }}</h3>
          <p hlmDialogDescription>Times are in {{ timeZone() }}.</p>
        </hlm-dialog-header>

        <form class="flex min-h-0 flex-col gap-4" (submit)="$event.preventDefault(); save()">
          <div appDialogBody class="flex flex-col gap-4 py-2">
            <div hlmField>
              <label hlmFieldLabel for="booking-title">What's it for?</label>
              <input
                hlmInput
                id="booking-title"
                placeholder="e.g. Sprint planning"
                [formField]="bookingForm.title"
              />
            </div>
            <div hlmField>
              <label hlmFieldLabel for="booking-date">Date</label>
              <hlm-date-picker
                align="start"
                autoCloseOnSelect
                [date]="pickedDate()"
                [formatDate]="formatDate"
                [disabled]="bookingForm.date().disabled()"
                (dateChange)="pickDate($event)"
              >
                <hlm-date-picker-trigger buttonId="booking-date" class="w-full"
                  >Pick a date</hlm-date-picker-trigger
                >
              </hlm-date-picker>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div hlmField>
                <label hlmFieldLabel for="booking-start">Start</label>
                <input hlmInput id="booking-start" type="time" [formField]="bookingForm.start" />
              </div>
              <div hlmField>
                <label hlmFieldLabel for="booking-end">End</label>
                <input hlmInput id="booking-end" type="time" [formField]="bookingForm.end" />
              </div>
            </div>
            @if (endsNextDay()) {
              <p class="text-muted-foreground -mt-2 text-sm">Ends the next day.</p>
            }
            @for (err of bookingForm.end().errors(); track err.kind) {
              <hlm-field-error forceShow>{{ err.message }}</hlm-field-error>
            }
            @if (error()) {
              <p class="text-destructive text-sm" role="alert">{{ error() }}</p>
            }

            @if (editing()?.startLocked) {
              <p class="text-muted-foreground text-sm">
                This meeting has started, so only its end can change.
              </p>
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
  readonly saveHandler = input.required<(booking: BookingRequest) => Promise<unknown>>();
  /** Calls off the booking being edited. Without one, there's no way to from here. */
  readonly cancelHandler = input<(bookingId: string) => Promise<unknown>>();

  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  /** The booking being edited, or null when making a new one. */
  protected readonly editing = signal<BookingEdit | null>(null);
  protected readonly model = signal<BookingFormModel>({ title: '', date: '', start: '', end: '' });

  /**
   * The date as the picker holds it: a local `Date` for the `YYYY-MM-DD` day,
   * or `undefined` for none (its calendar can't take `null`).
   */
  protected readonly pickedDate = computed(() => parseDateInput(this.model().date) ?? undefined);
  private readonly dateFormat = new Intl.DateTimeFormat(inject(LOCALE_ID), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  protected readonly formatDate = (date: Date): string => this.dateFormat.format(date);

  /** Picking the chosen day again clears it, which leaves the booking needing a date. */
  protected pickDate(date: Date | null): void {
    this.bookingForm.date().value.set(date ? toDateInputValue(date) : '');
  }
  /**
   * The times in the form as instants, or null while one is missing. An end
   * that isn't after the start is the next day's, as on Google Calendar, when
   * that keeps the meeting within the longest booking. A field left as it was
   * keeps the booking's own instant: a walk-up meeting starts mid-minute and the
   * server won't let that start move, and around the clocks going back a wall
   * time can name either of two instants.
   */
  private readonly span = computed(() => {
    const { date, start, end } = this.model();
    if (!date || !start || !end) return null;
    const editing = this.editing();
    const opened = editing && slotDraft(editing.start, editing.end, this.timeZone());
    const kept = (field: 'start' | 'end', time: string) =>
      editing && opened!.date === date && opened![field] === time ? editing[field] : null;
    const startAt = kept('start', start) ?? this.toInstant(date, start);
    let endAt = kept('end', end) ?? this.toInstant(date, end);
    if (endAt <= startAt) {
      const nextDay = this.toInstant(addDays(date, 1), end);
      if (nextDay - startAt <= MAX_BOOKING_MINUTES * 60_000) endAt = nextDay;
    }
    return { start: startAt, end: endAt };
  });
  protected readonly endsNextDay = computed(() => {
    const span = this.span();
    return (
      !!span && span.end > span.start && dayKeyAt(this.timeZone(), span.end) !== this.model().date
    );
  });
  protected readonly bookingForm = form(this.model, (path) => {
    // Sets the input's maxlength, so the title can't get too long to save.
    maxLength(path.title, 120);
    // A meeting under way keeps its start: the server won't move it.
    disabled(path.date, () => !!this.editing()?.startLocked);
    disabled(path.start, () => !!this.editing()?.startLocked);
    required(path.date, { message: 'Pick a date' });
    required(path.start, { message: 'Pick a start time' });
    required(path.end, { message: 'Pick an end time' });
    validate(path.end, () => {
      const span = this.span();
      return span && span.end <= span.start
        ? { kind: 'order', message: 'The meeting must end after it starts' }
        : null;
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

  open(slot: BookingSlotDraft): void {
    this.show(null, { title: '', ...slot });
  }

  /** Opens on an existing booking, to change its title and times. */
  edit(booking: BookingEdit): void {
    this.show(booking, {
      title: booking.title,
      ...slotDraft(booking.start, booking.end, this.timeZone()),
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
        const editing = this.editing();
        // The form is valid to get here, so every time is filled in.
        const { start, end } = this.span()!;
        await this.saveHandler()({
          title: this.model().title.trim(),
          start,
          end,
          ...(editing && { bookingId: editing.bookingId }),
        });
        if (current()) this.dialog().close(undefined);
      } catch (err) {
        if (current()) this.error.set(bookingErrorMessage(err));
      }
    });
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

  /** Date and time inputs only ever hold `YYYY-MM-DD` and `HH:mm`. */
  private toInstant(date: string, time: string): number {
    const [year, month, day] = date.split('-').map(Number) as [number, number, number];
    const [hour, minute] = time.split(':').map(Number) as [number, number];
    return zonedTimeToUtc({ year, month, day, hour, minute }, this.timeZone());
  }
}
