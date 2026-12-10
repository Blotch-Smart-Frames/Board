import {
  Component,
  DOCUMENT,
  computed,
  inject,
  input,
  resource,
  signal,
  viewChild,
} from '@angular/core';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialog, HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { RoomsAdminService } from '../../../core/services/rooms-admin.service';
import { bookingErrorMessage } from '../../../core/services/rooms-booking.service';
import { HoldToConfirm } from '../../../shared/components/hold-to-confirm/hold-to-confirm';
import {
  LINKABLE_CALENDAR_ACCESS,
  type GoogleCalendarOption,
  type OfficeGoogleConnection,
  type Room,
} from '../../../shared/types/board';

/** A calendar as the room picker offers it. */
type CalendarChoice = { id: string; label: string; linkable: boolean };

function choiceFor(calendar: GoogleCalendarOption): CalendarChoice {
  const linkable = LINKABLE_CALENDAR_ACCESS.includes(calendar.access);
  const notes = [
    calendar.isResource && 'room',
    calendar.primary && 'main calendar',
    !linkable && 'busy times only',
    calendar.access === 'reader' && 'read only',
  ].filter(Boolean);
  return {
    id: calendar.id,
    label: notes.length > 0 ? `${calendar.name} (${notes.join(', ')})` : calendar.name,
    linkable,
  };
}

/**
 * The office's Google account, and which Google calendar each room uses.
 * Admins connect the account; room managers link rooms to its calendars.
 * Opened with `open()`.
 */
@Component({
  selector: 'app-office-google-dialog',
  imports: [HlmDialogImports, HlmButton, HlmFieldImports, HlmInput, HlmSpinner, HoldToConfirm],
  template: `
    <hlm-dialog #dialog>
      <hlm-dialog-content *hlmDialogPortal class="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <hlm-dialog-header>
          <h3 hlmDialogTitle>Google Calendar</h3>
          <p hlmDialogDescription>
            Link rooms to their Google calendars, so meetings booked in Google show in Board and on
            door displays.
          </p>
        </hlm-dialog-header>

        <section class="flex flex-col gap-3" aria-labelledby="google-account-heading">
          <h4 id="google-account-heading" class="text-sm font-medium">Google account</h4>
          @if (google(); as account) {
            <p class="text-sm">
              Connected as <span class="font-medium">{{ account.email }}</span>
            </p>
            @if (account.status === 'reauth_required') {
              <p class="text-destructive text-sm" role="alert">
                Google stopped accepting Board's access.
                @if (canConnect()) {
                  Connect the account again to keep the rooms' calendars in step.
                } @else {
                  Ask an office admin to connect the account again.
                }
              </p>
            }
            @if (canConnect()) {
              <div class="flex flex-wrap gap-2">
                @if (account.status === 'reauth_required') {
                  <button hlmBtn type="button" [disabled]="connecting()" (click)="connect()">
                    Connect again
                  </button>
                }
                <button
                  hlmBtn
                  variant="outline"
                  type="button"
                  class="relative isolate overflow-hidden"
                  [disabled]="disconnecting()"
                  appHoldToConfirm
                  (confirmed)="disconnect()"
                >
                  <span
                    class="hold-to-confirm-fill bg-destructive/25 dark:bg-destructive/35 absolute inset-0 -z-10"
                    aria-hidden="true"
                  ></span>
                  Hold to disconnect
                </button>
              </div>
            }
          } @else if (canConnect()) {
            <p class="text-muted-foreground text-sm">
              Connect a Google account that can see the rooms' calendars. Google asks you to let
              Board see and edit events, and see your calendar list.
            </p>
            <button
              hlmBtn
              type="button"
              class="self-start"
              [disabled]="connecting()"
              (click)="connect()"
            >
              Connect Google account
            </button>
          } @else {
            <p class="text-muted-foreground text-sm">
              No Google account is connected yet. An office admin can connect one, then you can link
              rooms to their calendars here.
            </p>
          }
        </section>

        @if (google()?.status === 'connected') {
          <section
            class="flex flex-col gap-3 border-t pt-4"
            aria-labelledby="room-calendars-heading"
          >
            <h4 id="room-calendars-heading" class="text-sm font-medium">Room calendars</h4>
            @if (calendars.error(); as failure) {
              <p class="text-destructive text-sm" role="alert">{{ errorMessage(failure) }}</p>
            } @else if (calendars.hasValue()) {
              @let choices = toChoices(calendars.value());
              @if (roomList().length === 0) {
                <p class="text-muted-foreground text-sm">Add a room, then link its calendar.</p>
              } @else {
                <ul class="flex flex-col gap-3" aria-label="Room calendars">
                  @for (room of roomList(); track room.id) {
                    <li hlmField>
                      <label hlmFieldLabel [for]="'room-calendar-' + room.id">{{
                        room.name
                      }}</label>
                      <select
                        hlmInput
                        [id]="'room-calendar-' + room.id"
                        [disabled]="busyRoomIds().has(room.id)"
                        (change)="choose(room, $event)"
                      >
                        <option value="" [selected]="!room.calendar">No calendar</option>
                        @if (room.calendar && !isListed(choices, room.calendar.id)) {
                          <option [value]="room.calendar.id" selected>
                            {{ room.calendar.name }} (no longer shared)
                          </option>
                        }
                        @for (choice of choices; track choice.id) {
                          <option
                            [value]="choice.id"
                            [selected]="room.calendar?.id === choice.id"
                            [disabled]="!choice.linkable"
                          >
                            {{ choice.label }}
                          </option>
                        }
                      </select>
                    </li>
                  }
                </ul>
                <p class="text-muted-foreground text-xs">
                  Calendars shared as busy times only can't be linked: Board needs to see their
                  events. Bookings made in Board are added to the room's calendar, unless the
                  account can only read it.
                </p>
              }
            } @else {
              <hlm-spinner class="size-5" aria-label="Loading calendars" />
            }
          </section>
        }

        @if (error()) {
          <p class="text-destructive text-sm" role="alert">{{ error() }}</p>
        }

        <hlm-dialog-footer>
          <button hlmBtn type="button" (click)="close()">Done</button>
        </hlm-dialog-footer>
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
export class OfficeGoogleDialog {
  /** Set whenever the dialog is open: it's opened from an office's page. */
  readonly officeId = input.required<string | null>();
  /** The office's connection, kept live so connecting and disconnecting show straight away. */
  readonly google = input<OfficeGoogleConnection | null>();
  /** The office's rooms, or `undefined` while they load. */
  readonly rooms = input<Room[]>();
  /** Whether to offer connecting and disconnecting the account: admins only. */
  readonly canConnect = input(true);

  private readonly admin = inject(RoomsAdminService);
  private readonly document = inject(DOCUMENT);
  private readonly dialog = viewChild.required<HlmDialog>('dialog');

  /** Bumped on each opening, so the calendar list is read afresh. */
  private readonly openings = signal(0);
  protected readonly connecting = signal(false);
  protected readonly disconnecting = signal(false);
  protected readonly busyRoomIds = signal<ReadonlySet<string>>(new Set());
  protected readonly error = signal<string | null>(null);

  protected readonly calendars = resource({
    params: () => {
      const officeId = this.officeId();
      return this.openings() > 0 && officeId && this.google()?.status === 'connected'
        ? { officeId, opening: this.openings() }
        : undefined;
    },
    loader: ({ params }) => this.admin.listGoogleCalendars(params.officeId),
  });
  protected readonly roomList = computed(() => this.rooms() ?? []);

  protected toChoices(calendars: GoogleCalendarOption[]): CalendarChoice[] {
    return calendars.map(choiceFor);
  }

  /** Whether `calendarId` is among the calendars the account can still see. */
  protected isListed(choices: CalendarChoice[], calendarId: string): boolean {
    return choices.some(({ id }) => id === calendarId);
  }

  protected readonly errorMessage = bookingErrorMessage;

  open(): void {
    this.error.set(null);
    // Rooms still saving stay marked: each request clears its own room when it settles.
    this.openings.update((count) => count + 1);
    this.dialog().open();
  }

  close(): void {
    this.dialog().close(undefined);
  }

  /** Sends the admin to Google to sign in. Google sends them back to the office page. */
  protected async connect(): Promise<void> {
    this.connecting.set(true);
    this.error.set(null);
    try {
      this.document.location.assign(await this.admin.startGoogleConnect(this.officeId() as string));
    } catch (err) {
      console.error('Starting a Google connection failed:', err);
      this.error.set(bookingErrorMessage(err));
      this.connecting.set(false);
    }
  }

  protected async disconnect(): Promise<void> {
    this.disconnecting.set(true);
    this.error.set(null);
    try {
      await this.admin.disconnectGoogle(this.officeId() as string);
    } catch (err) {
      console.error('Disconnecting Google failed:', err);
      this.error.set(bookingErrorMessage(err));
    } finally {
      this.disconnecting.set(false);
    }
  }

  /** Links the calendar picked for `room`, or unlinks it for "No calendar". */
  protected async choose(room: Room, event: Event): Promise<void> {
    const select = event.target as HTMLSelectElement;
    const calendarId = select.value;
    const ref = { officeId: this.officeId() as string, roomId: room.id };
    this.error.set(null);
    this.busyRoomIds.update((ids) => new Set(ids).add(room.id));
    try {
      await (calendarId
        ? this.admin.linkCalendar(ref, calendarId)
        : this.admin.unlinkCalendar(ref));
    } catch (err) {
      console.error('Changing a room calendar failed:', err);
      this.error.set(bookingErrorMessage(err));
      // Back to what's saved, which the room still has.
      select.value = room.calendar?.id ?? '';
    } finally {
      this.busyRoomIds.update((ids) => {
        const next = new Set(ids);
        next.delete(room.id);
        return next;
      });
    }
  }
}
