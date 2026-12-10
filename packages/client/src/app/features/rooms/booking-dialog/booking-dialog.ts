import { Component, computed, input, signal, viewChild } from '@angular/core';
import { FormField, form, maxLength, required, submit, validate } from '@angular/forms/signals';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { bookingErrorMessage } from '../../../core/services/rooms-booking.service';
import { zonedTimeToUtc } from '../../../shared/types/board';
import type { BookingSlotDraft } from '../data/room-time';

/** What the dialog hands its `saveHandler`. Times are epoch milliseconds. */
export type BookingRequest = { title: string; start: number; end: number };

type BookingFormModel = BookingSlotDraft & { title: string };

/**
 * Books a room. The times are wall-clock times in the office's zone, which is
 * shown, so someone booking from another country gets the slot they mean.
 */
@Component({
  selector: 'app-booking-dialog',
  imports: [HlmDialogImports, HlmButton, HlmFieldImports, HlmInput, HlmSpinner, FormField],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="sm:max-w-sm">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>Book {{ roomName() }}</h3>
          <p hlmDialogDescription>Times are in {{ timeZone() }}.</p>
        </hlm-dialog-header>

        <form class="flex flex-col gap-4 py-2" (submit)="$event.preventDefault(); save()">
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
            <input hlmInput id="booking-date" type="date" [formField]="bookingForm.date" />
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
          @for (err of bookingForm.end().errors(); track err.kind) {
            <hlm-field-error forceShow>{{ err.message }}</hlm-field-error>
          }
          @if (error()) {
            <p class="text-destructive text-sm" role="alert">{{ error() }}</p>
          }

          <hlm-dialog-footer>
            <button hlmBtn variant="outline" type="button" [disabled]="saving()" (click)="close()">
              Cancel
            </button>
            <button hlmBtn type="submit" [disabled]="bookingForm().invalid() || saving()">
              @if (saving()) {
                <hlm-spinner class="size-4" />
              } @else {
                Book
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

  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  protected readonly model = signal<BookingFormModel>({ title: '', date: '', start: '', end: '' });
  protected readonly bookingForm = form(this.model, (path) => {
    // Sets the input's maxlength, so the title can't get too long to save.
    maxLength(path.title, 120);
    required(path.date, { message: 'Pick a date' });
    required(path.start, { message: 'Pick a start time' });
    required(path.end, { message: 'Pick an end time' });
    validate(path.end, ({ value, valueOf }) =>
      value() && valueOf(path.start) && value() <= valueOf(path.start)
        ? { kind: 'order', message: 'The meeting must end after it starts' }
        : null,
    );
  });
  /**
   * The form's own submitting state, not one reset on reopening: while an earlier
   * booking is still being made, `submit()` ignores another, so Book waits for it.
   */
  protected readonly saving = computed(() => this.bookingForm().submitting());
  protected readonly error = signal<string | null>(null);
  /**
   * Counts openings. The dialog can be closed and reopened while a booking is
   * still being made, and that one must not close or show its error in the new one.
   */
  private session = 0;

  open(slot: BookingSlotDraft): void {
    this.model.set({ title: '', ...slot });
    this.error.set(null);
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
        const { title, date, start, end } = this.model();
        await this.saveHandler()({
          title: title.trim(),
          start: this.toInstant(date, start),
          end: this.toInstant(date, end),
        });
        if (current()) this.dialog().close(undefined);
      } catch (err) {
        if (current()) this.error.set(bookingErrorMessage(err));
      }
    });
  }

  /** Date and time inputs only ever hold `YYYY-MM-DD` and `HH:mm`. */
  private toInstant(date: string, time: string): number {
    const [year, month, day] = date.split('-').map(Number) as [number, number, number];
    const [hour, minute] = time.split(':').map(Number) as [number, number];
    return zonedTimeToUtc({ year, month, day, hour, minute }, this.timeZone());
  }
}
