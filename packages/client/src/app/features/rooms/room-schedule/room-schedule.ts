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
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { collectionSignal } from '../../../core/interop/signal-interop';
import { bookingErrorMessage } from '../../../core/services/rooms-booking.service';
import { HoldToConfirm } from '../../../shared/components/hold-to-confirm/hold-to-confirm';
import {
  addDays,
  dayKeyAt,
  dayKeyBounds,
  type ActionItemsInput,
  type AgendaInput,
  type Booking,
} from '../../../shared/types/board';
import { OfficeStore } from '../data/office.store';
import { formatDay, suggestedSlot } from '../data/room-time';
import { ActionItemsDialog } from '../action-items-dialog/action-items-dialog';
import { BookingDialog, type BookingRequest } from '../booking-dialog/booking-dialog';
import { MeetingAgendaDialog } from '../meeting-agenda-dialog/meeting-agenda-dialog';
import { MeetingTasks } from '../meeting-tasks/meeting-tasks';
import { RoomStatusBadge } from '../room-status-badge/room-status-badge';

const MINUTE = 60_000;
/** How much "Extend" adds. */
export const EXTEND_MINUTES = 15;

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

/** One room's bookings, a day at a time (`rooms/:officeId/:roomId`). */
@Component({
  selector: 'app-room-schedule',
  imports: [
    ActionItemsDialog,
    BookingDialog,
    HlmBadge,
    HlmButton,
    HlmEmptyImports,
    HlmSpinner,
    HoldToConfirm,
    MeetingAgendaDialog,
    MeetingTasks,
    NgIcon,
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
        <button hlmBtn type="button" (click)="openBooking()">
          <ng-icon name="lucidePlus" class="mr-2" />
          Book
        </button>
      </header>

      <nav class="mt-6 flex flex-wrap items-center gap-2" aria-label="Choose a day">
        <button
          hlmBtn
          variant="outline"
          size="icon"
          type="button"
          aria-label="Previous day"
          (click)="shiftDay(-1)"
        >
          <ng-icon name="lucideChevronLeft" />
        </button>
        <button
          hlmBtn
          variant="outline"
          type="button"
          [disabled]="day() === store.today()"
          (click)="day.set(store.today())"
        >
          Today
        </button>
        <button
          hlmBtn
          variant="outline"
          size="icon"
          type="button"
          aria-label="Next day"
          (click)="shiftDay(1)"
        >
          <ng-icon name="lucideChevronRight" />
        </button>
        <h2 class="ml-2 text-lg font-medium" aria-live="polite">{{ dayLabel() }}</h2>
      </nav>

      @if (items(); as items) {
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
        <hlm-spinner class="mt-6 size-6" />
      }
    } @else if (store.rooms()) {
      <hlm-empty class="mt-10">
        <hlm-empty-header>
          <div hlmEmptyTitle>Room not found</div>
          <div hlmEmptyDescription>It may have been deleted.</div>
        </hlm-empty-header>
      </hlm-empty>
    } @else {
      <hlm-spinner class="mt-10 size-6" />
    }

    <app-booking-dialog
      #bookingDialog
      [roomName]="room()?.name ?? 'room'"
      [timeZone]="store.timeZone()"
      [saveHandler]="book"
    />
    <app-meeting-agenda-dialog #agendaDialog [saveHandler]="saveAgenda" />
    <app-action-items-dialog #actionItemsDialog [saveHandler]="addActionItems" />
  `,
})
export class RoomSchedule {
  protected readonly store = inject(OfficeStore);
  private readonly locale = inject(LOCALE_ID);
  private readonly bookingDialog = viewChild.required<BookingDialog>('bookingDialog');
  private readonly agendaDialog = viewChild.required<MeetingAgendaDialog>('agendaDialog');
  private readonly actionItemsDialog = viewChild.required<ActionItemsDialog>('actionItemsDialog');

  protected readonly extendMinutes = EXTEND_MINUTES;

  /** The day on show, as `YYYY-MM-DD`; back to today when the date changes. */
  protected readonly day = linkedSignal(() => this.store.today());
  /** Bookings with a change on its way, each until its own change finishes. */
  protected readonly busyIds = signal<ReadonlySet<string>>(new Set());

  protected readonly room = computed(() =>
    this.store.rooms()?.find((room) => room.id === this.store.roomId()),
  );
  protected readonly dayLabel = computed(() =>
    formatDay(this.locale, this.store.timeZone(), this.day()),
  );

  private readonly bookings = collectionSignal<Booking>(() => {
    const roomId = this.store.roomId();
    return roomId ? this.store.dayBookingsQuery(this.day(), roomId) : null;
  });

  protected readonly items = computed<ScheduleItem[] | undefined>(() => {
    const bookings = this.bookings();
    const room = this.room();
    if (!bookings || !room) return undefined;
    const dayStart = dayKeyBounds(this.day(), this.store.timeZone()).start;
    const now = this.store.now();
    const time = this.store.formatTime();
    const userId = this.store.currentUserId();
    const canManage = this.store.canManage();
    return bookings
      .filter((booking) => booking.status !== 'cancelled' && booking.end.toMillis() > dayStart)
      .map((booking): ScheduleItem => {
        const start = booking.start.toMillis();
        const end = booking.end.toMillis();
        const live = booking.status === 'confirmed';
        const canChange = canManage || booking.organizer.uid === userId;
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
    this.bookingDialog().open(
      suggestedSlot(
        this.day(),
        this.store.today(),
        this.store.now(),
        this.store.timeZone(),
        this.bookings() ?? [],
      ),
    );
  }

  protected readonly book = async ({ title, start, end }: BookingRequest): Promise<void> => {
    const shown = this.day();
    await this.store.bookRoom(this.room()!.id, title, start, end);
    // Show the day it was booked for, unless someone picked another day while it was being made.
    if (this.day() === shown) this.day.set(dayKeyAt(this.store.timeZone(), start));
  };

  protected openAgenda(booking: Booking): void {
    this.agendaDialog().open(booking, this.room()!.privacy);
  }

  protected openActionItems(booking: Booking): void {
    this.actionItemsDialog().open(booking);
  }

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
