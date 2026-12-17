import {
  Component,
  LOCALE_ID,
  computed,
  inject,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideArrowLeft,
  lucideCalendarX,
  lucideChevronLeft,
  lucideChevronRight,
  lucidePlus,
} from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmEmptyImports } from '@spartan-ng/helm/empty';
import { HlmToggleGroupImports } from '@spartan-ng/helm/toggle-group';
import { isMobileSignal } from '../../../core/interop/breakpoint-signal';
import { collectionSignal } from '../../../core/interop/signal-interop';
import { bookingErrorMessage } from '../../../core/services/rooms-booking.service';
import { HoldToConfirm } from '../../../shared/components/hold-to-confirm/hold-to-confirm';
import { LoadError } from '../../../shared/components/load-error/load-error';
import {
  addDays,
  dayKeyAt,
  dayKeyBounds,
  type ActionItemsInput,
  type AgendaInput,
  type Booking,
} from '../../../shared/types/board';
import { bookingAccess } from '../data/booking-access';
import { OfficeStore } from '../data/office.store';
import {
  dayKeysFrom,
  formatDay,
  formatDayRange,
  draftSpan,
  slotDraft,
  suggestedSlot,
  weekStartKey,
} from '../data/room-time';
import { ActionItemsDialog } from '../action-items-dialog/action-items-dialog';
import { BookingDetailsDialog } from '../booking-details-dialog/booking-details-dialog';
import { BookingDialog, type BookingRequest } from '../booking-dialog/booking-dialog';
import { BookingListSkeleton } from '../booking-list-skeleton/booking-list-skeleton';
import { MeetingAgendaDialog } from '../meeting-agenda-dialog/meeting-agenda-dialog';
import { MeetingTasks } from '../meeting-tasks/meeting-tasks';
import { RoomCalendar, type PickedSlot } from '../room-calendar/room-calendar';
import { RoomSkeleton } from '../room-skeleton/room-skeleton';
import { RoomStatusBadge } from '../room-status-badge/room-status-badge';

const MINUTE = 60_000;
/** How much "Extend" adds. */
export const EXTEND_MINUTES = 15;

/** The week on a calendar, or one day's bookings in a list with what can be done about each. */
export type ScheduleView = 'week' | 'day';

type ScheduleItem = {
  booking: Booking;
  time: string;
  note: string | null;
  canCheckIn: boolean;
  canCancel: boolean;
  canEnd: boolean;
  canExtend: boolean;
  canEditAgenda: boolean;
  canAddActionItems: boolean;
};

function noteFor(booking: Booking): string | null {
  if (booking.status === 'ended') return 'Ended early';
  if (booking.status === 'released') return 'Released: nobody checked in';
  if (booking.checkedInAt) return 'Checked in';
  if (booking.checkInDeadline) return 'Needs check-in';
  return null;
}

/**
 * One room's bookings (`rooms/:officeId/:roomId`): a week on a calendar, a
 * day on a phone, or a day's list with check-in and the rest.
 */
@Component({
  selector: 'app-room-schedule',
  imports: [
    ActionItemsDialog,
    BookingDetailsDialog,
    BookingDialog,
    BookingListSkeleton,
    HlmBadge,
    HlmButton,
    HlmEmptyImports,
    HlmToggleGroupImports,
    HoldToConfirm,
    LoadError,
    MeetingAgendaDialog,
    MeetingTasks,
    NgIcon,
    RoomCalendar,
    RoomSkeleton,
    RoomStatusBadge,
    RouterLink,
  ],
  providers: [
    provideIcons({
      lucideArrowLeft,
      lucideCalendarX,
      lucideChevronLeft,
      lucideChevronRight,
      lucidePlus,
    }),
  ],
  template: `
    <a hlmBtn variant="ghost" size="sm" class="-ml-3" [routerLink]="['/rooms', store.officeId()]">
      <ng-icon name="lucideArrowLeft" class="mr-2" />
      All rooms
    </a>

    @if (room(); as room) {
      <header class="mt-2 flex flex-wrap items-start justify-between gap-4">
        <div class="min-w-0">
          <h1 class="truncate text-2xl font-semibold">{{ room.name }}</h1>
          <p class="text-muted-foreground text-sm">
            Seats {{ room.capacity }}
            @if (room.floor) {
              · {{ room.floor }}
            }
          </p>
          @if (store.roomStatuses().get(room.id); as status) {
            <app-room-status-badge class="mt-2" [status]="status" />
          }
        </div>
        @if (store.canBook()) {
          <button hlmBtn type="button" (click)="openBooking()">
            <ng-icon name="lucidePlus" class="mr-2" />
            Book
          </button>
        }
      </header>

      <nav class="mt-6 flex flex-wrap items-center gap-2" [attr.aria-label]="'Choose a ' + unit()">
        <button
          hlmBtn
          variant="outline"
          size="icon"
          type="button"
          [attr.aria-label]="'Previous ' + unit()"
          (click)="shiftDay(-step())"
        >
          <ng-icon name="lucideChevronLeft" />
        </button>
        <button
          hlmBtn
          variant="outline"
          type="button"
          [disabled]="shownDays().includes(store.today())"
          (click)="day.set(store.today())"
        >
          Today
        </button>
        <button
          hlmBtn
          variant="outline"
          size="icon"
          type="button"
          [attr.aria-label]="'Next ' + unit()"
          (click)="shiftDay(step())"
        >
          <ng-icon name="lucideChevronRight" />
        </button>
        <h2 class="ml-2 text-lg font-medium" aria-live="polite">{{ heading() }}</h2>
        <div
          hlmToggleGroup
          type="single"
          size="sm"
          class="ml-auto"
          aria-label="Show"
          [nullable]="false"
          [value]="view()"
          (valueChange)="view.set($event === 'day' ? 'day' : 'week')"
        >
          <button hlmToggleGroupItem value="week">{{ mobile() ? 'Calendar' : 'Week' }}</button>
          <button hlmToggleGroupItem value="day">List</button>
        </div>
      </nav>

      @if (bookings.error()) {
        <!-- Not an empty calendar or "free all day": nothing is known about the room. -->
        <app-load-error
          class="mt-6"
          title="Couldn't load this room's bookings"
          (retry)="bookings.retry()"
        />
      } @else if (view() === 'week') {
        <app-room-calendar
          class="mt-4"
          [days]="shownDays()"
          [bookings]="bookings()"
          (slotPicked)="openBookingAt($event)"
          (bookingOpened)="openExisting($event)"
        />
      } @else if (items(); as items) {
        @if (items.length === 0) {
          <hlm-empty class="mt-6">
            <hlm-empty-header>
              <hlm-empty-media variant="icon">
                <ng-icon name="lucideCalendarX" />
              </hlm-empty-media>
              <div hlmEmptyTitle>Nothing booked</div>
              <div hlmEmptyDescription>{{ room.name }} is free all day.</div>
            </hlm-empty-header>
          </hlm-empty>
        } @else {
          <ul class="mt-4 flex flex-col gap-3" aria-label="Bookings">
            @for (item of items; track item.booking.id) {
              <li class="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
                <div class="min-w-0">
                  <p class="font-medium">{{ item.time }}</p>
                  <p class="truncate">{{ item.booking.title || 'Untitled meeting' }}</p>
                  <p class="text-muted-foreground text-sm">
                    Booked by {{ item.booking.organizer.name
                    }}{{ item.booking.source === 'google' ? ' in Google Calendar' : '' }}
                  </p>
                  @if (item.note) {
                    <span hlmBadge variant="outline" class="mt-1">{{ item.note }}</span>
                  }
                  <app-meeting-tasks [booking]="item.booking" />
                </div>
                <div class="flex flex-wrap gap-2">
                  @if (item.canCheckIn) {
                    <button
                      hlmBtn
                      size="sm"
                      type="button"
                      [disabled]="busyIds().has(item.booking.id)"
                      (click)="checkIn(item.booking)"
                    >
                      Check in
                    </button>
                  }
                  @if (item.canExtend) {
                    <button
                      hlmBtn
                      variant="outline"
                      size="sm"
                      type="button"
                      [disabled]="busyIds().has(item.booking.id)"
                      (click)="extend(item.booking)"
                    >
                      Extend {{ extendMinutes }} min
                    </button>
                  }
                  @if (item.canEnd) {
                    <button
                      hlmBtn
                      variant="outline"
                      size="sm"
                      type="button"
                      [disabled]="busyIds().has(item.booking.id)"
                      (click)="end(item.booking)"
                    >
                      End now
                    </button>
                  }
                  @if (item.canEditAgenda) {
                    <button
                      hlmBtn
                      variant="outline"
                      size="sm"
                      type="button"
                      (click)="openAgenda(item.booking)"
                    >
                      Agenda
                    </button>
                  }
                  @if (item.canAddActionItems) {
                    <button
                      hlmBtn
                      variant="outline"
                      size="sm"
                      type="button"
                      (click)="openActionItems(item.booking)"
                    >
                      Action items
                    </button>
                  }
                  @if (item.canCancel) {
                    <button
                      hlmBtn
                      variant="outline"
                      size="sm"
                      type="button"
                      class="relative isolate overflow-hidden"
                      [disabled]="busyIds().has(item.booking.id)"
                      appHoldToConfirm
                      (confirmed)="cancel(item.booking)"
                    >
                      <span
                        class="hold-to-confirm-fill bg-destructive/25 dark:bg-destructive/35 absolute inset-0 -z-10"
                        aria-hidden="true"
                      ></span>
                      Hold to cancel
                    </button>
                  }
                </div>
              </li>
            }
          </ul>
        }
      } @else {
        <div class="mt-4" role="status" aria-label="Loading bookings">
          <app-booking-list-skeleton />
        </div>
      }
    } @else if (store.rooms()) {
      <hlm-empty class="mt-10">
        <hlm-empty-header>
          <div hlmEmptyTitle>Room not found</div>
          <div hlmEmptyDescription>It may have been deleted.</div>
        </hlm-empty-header>
      </hlm-empty>
    } @else {
      <app-room-skeleton [view]="view()" />
    }

    <app-booking-dialog
      #bookingDialog
      [roomName]="room()?.name ?? 'room'"
      [timeZone]="store.timeZone()"
      [now]="store.now()"
      [people]="store.attendeeOptions()"
      [allowGuests]="store.canAskGuests()"
      [saveHandler]="book"
      [cancelHandler]="cancelFromDialog"
    />
    <app-booking-details-dialog #detailsDialog />
    <app-meeting-agenda-dialog #agendaDialog [saveHandler]="saveAgenda" />
    <app-action-items-dialog #actionItemsDialog [saveHandler]="addActionItems" />
  `,
})
export class RoomSchedule {
  protected readonly store = inject(OfficeStore);
  private readonly locale = inject(LOCALE_ID);
  private readonly bookingDialog = viewChild.required<BookingDialog>('bookingDialog');
  private readonly detailsDialog = viewChild.required<BookingDetailsDialog>('detailsDialog');
  private readonly agendaDialog = viewChild.required<MeetingAgendaDialog>('agendaDialog');
  private readonly actionItemsDialog = viewChild.required<ActionItemsDialog>('actionItemsDialog');

  protected readonly extendMinutes = EXTEND_MINUTES;

  /** The day on show, or in the week on show, as `YYYY-MM-DD`; back to today when the date changes. */
  protected readonly day = linkedSignal(() => this.store.today());
  protected readonly view = signal<ScheduleView>('week');
  protected readonly mobile = isMobileSignal();
  /** The calendar shows a week, but a phone has room for only a day. */
  private readonly weekly = computed(() => this.view() === 'week' && !this.mobile());
  protected readonly step = computed(() => (this.weekly() ? 7 : 1));
  protected readonly unit = computed(() => (this.weekly() ? 'week' : 'day'));
  protected readonly shownDays = computed(() =>
    this.weekly() ? dayKeysFrom(weekStartKey(this.day()), 7) : [this.day()],
  );
  /** Bookings with a change on its way, each until its own change finishes. */
  protected readonly busyIds = signal<ReadonlySet<string>>(new Set());

  protected readonly room = computed(() =>
    this.store.rooms()?.find((room) => room.id === this.store.roomId()),
  );
  protected readonly heading = computed(() => {
    const days = this.shownDays();
    const zone = this.store.timeZone();
    return days.length === 1
      ? formatDay(this.locale, zone, days[0]!)
      : formatDayRange(this.locale, zone, days[0]!, days[days.length - 1]!);
  });

  protected readonly bookings = collectionSignal<Booking>(() => {
    const roomId = this.store.roomId();
    const days = this.shownDays();
    return roomId ? this.store.bookingsQuery(days[0]!, days.length, roomId) : null;
  });

  protected readonly items = computed<ScheduleItem[] | undefined>(() => {
    const bookings = this.bookings();
    const room = this.room();
    if (!bookings || !room) return undefined;
    const dayStart = dayKeyBounds(this.day(), this.store.timeZone()).start;
    const now = this.store.now();
    const time = this.store.formatTime();
    const viewer = {
      userId: this.store.currentUserId(),
      canManageBookings: this.store.canManageBookings(),
      now,
    };
    return bookings
      .filter((booking) => booking.status !== 'cancelled' && booking.end.toMillis() > dayStart)
      .map((booking): ScheduleItem => {
        const start = booking.start.toMillis();
        const end = booking.end.toMillis();
        const live = booking.status === 'confirmed';
        const { canChange } = bookingAccess(booking, viewer);
        // A meeting from Google Calendar is moved or called off there.
        const fromBoard = booking.source !== 'google';
        const deadline = booking.checkInDeadline?.toMillis();
        const checkInOpens = start - room.checkIn.opensMinutesBefore * MINUTE;
        return {
          booking,
          time: `${time(start)} – ${time(end)}`,
          note: noteFor(booking),
          canCheckIn:
            live &&
            deadline !== undefined &&
            !booking.checkedInAt &&
            now >= checkInOpens &&
            now < deadline,
          canCancel: canChange && live && fromBoard && start > now,
          canEnd: canChange && live && start <= now && now < end,
          canExtend: canChange && live && fromBoard && end > now,
          canEditAgenda: canChange && live && end > now,
          // During or after, since notes are often written up later.
          canAddActionItems: start <= now && booking.status !== 'released',
        };
      });
  });

  protected shiftDay(days: number): void {
    this.day.update((day) => addDays(day, days));
  }

  protected openBooking(): void {
    const zone = this.store.timeZone();
    this.bookingDialog().open(
      draftSpan(
        suggestedSlot(
          this.day(),
          this.store.today(),
          this.store.now(),
          zone,
          this.bookings() ?? [],
        ),
        zone,
      ),
    );
  }

  /** Books a slot picked on the calendar. */
  protected openBookingAt({ start, end }: PickedSlot): void {
    this.bookingDialog().open({ start, end });
  }

  /** Edits a booking the person can change; otherwise shows who has the room. */
  protected openExisting(booking: Booking): void {
    const zone = this.store.timeZone();
    const start = booking.start.toMillis();
    const end = booking.end.toMillis();
    const access = bookingAccess(booking, {
      userId: this.store.currentUserId(),
      canManageBookings: this.store.canManageBookings(),
      now: this.store.now(),
    });
    if (access.canEdit) {
      this.bookingDialog().edit({
        bookingId: booking.id,
        title: booking.title,
        start,
        end,
        description: booking.description,
        attendees: booking.attendees,
        startLocked: !access.canMove,
        canCancel: access.canMove,
      });
      return;
    }
    const time = this.store.formatTime();
    const day = formatDay(this.locale, zone, slotDraft(start, end, zone).date);
    this.detailsDialog().open({ booking, when: `${day}, ${time(start)} – ${time(end)}` });
  }

  protected readonly book = async ({ bookingId, ...booking }: BookingRequest) => {
    const shown = this.day();
    const { start } = booking;
    await (bookingId
      ? this.store.updateBooking(bookingId, booking)
      : this.store.bookRoom(this.room()!.id, booking));
    // Show the day it's booked for, unless someone picked another day while it was being saved.
    if (this.day() === shown) this.day.set(dayKeyAt(this.store.timeZone(), start));
  };

  protected openAgenda(booking: Booking): void {
    this.agendaDialog().open(booking, this.room()!.privacy);
  }

  protected openActionItems(booking: Booking): void {
    this.actionItemsDialog().open(booking);
  }

  protected readonly cancelFromDialog = (bookingId: string) => this.store.cancelBooking(bookingId);

  protected readonly saveAgenda = (bookingId: string, agenda: AgendaInput | null) =>
    this.store.setAgenda(bookingId, agenda);

  protected readonly addActionItems = (bookingId: string, items: ActionItemsInput) =>
    this.store.captureActionItems(bookingId, items);

  protected checkIn(booking: Booking): Promise<void> {
    return this.run(booking, () => this.store.checkIn(booking.id));
  }

  protected extend(booking: Booking): Promise<void> {
    const end = booking.end.toMillis() + EXTEND_MINUTES * MINUTE;
    return this.run(booking, () => this.store.extendBooking(booking.id, end));
  }

  protected end(booking: Booking): Promise<void> {
    return this.run(booking, () => this.store.endBooking(booking.id));
  }

  protected cancel(booking: Booking): Promise<void> {
    return this.run(booking, () => this.store.cancelBooking(booking.id));
  }

  private async run(booking: Booking, action: () => Promise<unknown>): Promise<void> {
    this.busyIds.update((ids) => new Set(ids).add(booking.id));
    try {
      await action();
    } catch (err) {
      toast.error(bookingErrorMessage(err));
    } finally {
      this.busyIds.update((ids) => {
        const rest = new Set(ids);
        rest.delete(booking.id);
        return rest;
      });
    }
  }
}
