import {
  Component,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideCalendar,
  lucideCloudAlert,
  lucideDoorOpen,
  lucideListChecks,
  lucideLogOut,
  lucidePlus,
  lucideSettings,
  lucideTrash2,
  lucideUsers,
} from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmAlertImports } from '@spartan-ng/helm/alert';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmEmptyImports } from '@spartan-ng/helm/empty';
import { HlmToggleGroupImports } from '@spartan-ng/helm/toggle-group';
import { HoldToConfirm } from '../../../shared/components/hold-to-confirm/hold-to-confirm';
import type {
  CreateOfficeInput,
  FacilityOption,
  GoogleConnectOutcome,
  Office,
  OfficeFacilityChanges,
  Room,
  RoomSettingsInput,
} from '../../../shared/types/board';
import { OfficeStore } from '../data/office.store';
import { draftSpan, suggestedSlot } from '../data/room-time';
import { BookingDialog, type BookingRequest } from '../booking-dialog/booking-dialog';
import { OfficeFacilitiesDialog } from '../office-facilities-dialog/office-facilities-dialog';
import { OfficeFormDialog } from '../office-form-dialog/office-form-dialog';
import { OfficeGoogleDialog } from '../office-google-dialog/office-google-dialog';
import {
  OfficeMembersDialog,
  type AssignableRole,
} from '../office-members-dialog/office-members-dialog';
import { OfficeSkeleton } from '../office-skeleton/office-skeleton';
import { RoomCard } from '../room-card/room-card';
import { RoomDoorDialog } from '../room-door-dialog/room-door-dialog';
import { RoomFormDialog } from '../room-form-dialog/room-form-dialog';

/** Why connecting a Google account didn't work, by the outcome Google's return carries. */
const GOOGLE_CONNECT_ERRORS: Record<Exclude<GoogleConnectOutcome, 'connected'>, string> = {
  denied: "The Google account wasn't connected: Google says access wasn't allowed.",
  scopes:
    'Board needs to see and edit calendar events and see your calendar list. Connect again and leave those boxes ticked.',
  expired: 'That sign-in took too long, or was already used. Try connecting again.',
  forbidden: 'Only office admins can connect a Google account.',
  error: "Couldn't connect the Google account. Please try again.",
};

/** The filter for rooms that are free right now, beside the facility filters. */
const FREE_NOW = 'free-now';

const facilityKeys = (room: Room) => [...room.amenities, ...(room.customFacilities ?? [])];

/**
 * One office: its rooms, filtered by what's free and what they have. Admins
 * and room managers also set up rooms and the office's facilities; admins
 * manage members and settings.
 */
@Component({
  selector: 'app-office-view',
  imports: [
    BookingDialog,
    HlmAlertImports,
    HlmButton,
    HlmEmptyImports,
    HlmToggleGroupImports,
    HoldToConfirm,
    NgIcon,
    OfficeFacilitiesDialog,
    OfficeFormDialog,
    OfficeGoogleDialog,
    OfficeMembersDialog,
    OfficeSkeleton,
    RoomCard,
    RoomDoorDialog,
    RoomFormDialog,
  ],
  providers: [
    provideIcons({
      lucideCalendar,
      lucideCloudAlert,
      lucideDoorOpen,
      lucideListChecks,
      lucideLogOut,
      lucidePlus,
      lucideSettings,
      lucideTrash2,
      lucideUsers,
    }),
  ],
  template: `
    @if (store.office(); as office) {
      <header class="flex flex-wrap items-start justify-between gap-4">
        <div class="min-w-0">
          <h1 class="truncate text-2xl font-semibold">{{ office.name }}</h1>
          <p class="text-muted-foreground text-sm">{{ office.timeZone }}</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button hlmBtn variant="outline" type="button" (click)="membersDialog.open()">
            <ng-icon name="lucideUsers" class="mr-2" />
            Members ({{ office.memberIds.length }})
          </button>
          @if (store.canManage()) {
            <button hlmBtn variant="outline" type="button" (click)="openSettings(office)">
              <ng-icon name="lucideSettings" class="mr-2" />
              Settings
            </button>
          }
          @if (store.canManageRooms()) {
            @if (store.canManage() || office.google) {
              <button hlmBtn variant="outline" type="button" (click)="googleDialog.open()">
                <ng-icon name="lucideCalendar" class="mr-2" />
                Google Calendar
              </button>
            }
            <button hlmBtn variant="outline" type="button" (click)="facilitiesDialog.open()">
              <ng-icon name="lucideListChecks" class="mr-2" />
              Facilities
            </button>
            <button hlmBtn type="button" (click)="openNewRoom()">
              <ng-icon name="lucidePlus" class="mr-2" />
              Add room
            </button>
          }
          @if (store.role() === 'owner') {
            <button
              hlmBtn
              variant="destructive"
              type="button"
              class="relative isolate overflow-hidden"
              appHoldToConfirm
              (confirmed)="deleteOffice(office)"
            >
              <span
                class="hold-to-confirm-fill bg-destructive/25 dark:bg-destructive/35 absolute inset-0 -z-10"
                aria-hidden="true"
              ></span>
              <ng-icon name="lucideTrash2" class="mr-2" />
              Hold to delete office
            </button>
          } @else {
            <button
              hlmBtn
              variant="outline"
              type="button"
              class="relative isolate overflow-hidden"
              appHoldToConfirm
              (confirmed)="leaveOffice(office)"
            >
              <span
                class="hold-to-confirm-fill bg-destructive/25 dark:bg-destructive/35 absolute inset-0 -z-10"
                aria-hidden="true"
              ></span>
              <ng-icon name="lucideLogOut" class="mr-2" />
              Hold to leave
            </button>
          }
        </div>
      </header>

      @if (store.rooms(); as rooms) {
        @if (rooms.length === 0) {
          <hlm-empty class="mt-10">
            <hlm-empty-header>
              <hlm-empty-media variant="icon">
                <ng-icon name="lucideDoorOpen" />
              </hlm-empty-media>
              <div hlmEmptyTitle>No rooms yet</div>
              <div hlmEmptyDescription>
                @if (store.canManageRooms()) {
                  Add the meeting rooms in this office so people can see when they're free.
                } @else {
                  No one has added any meeting rooms to this office yet.
                }
              </div>
            </hlm-empty-header>
          </hlm-empty>
        } @else {
          <div
            hlmToggleGroup
            type="multiple"
            variant="outline"
            size="sm"
            spacing="2"
            class="mt-6 w-full flex-wrap"
            aria-label="Filter rooms"
            [value]="pickedFilters(rooms)"
            (valueChange)="setFilters($event)"
          >
            <button
              hlmToggleGroupItem
              class="data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground hover:data-[state=on]:bg-primary/90"
              [value]="freeNow"
            >
              Free now
            </button>
            @for (option of filterOptions(rooms); track option.key) {
              <button
                hlmToggleGroupItem
                class="data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground hover:data-[state=on]:bg-primary/90"
                [value]="option.key"
              >
                {{ option.label }}
              </button>
            }
          </div>
          @if (store.bookingsUnavailable()) {
            <div hlmAlert variant="destructive" class="mt-4">
              <ng-icon name="lucideCloudAlert" />
              <h2 hlmAlertTitle>Couldn't load today's bookings</h2>
              <p hlmAlertDescription>
                Rooms' status is unavailable until they load. Check your connection, then try again.
              </p>
              <button
                hlmAlertAction
                hlmBtn
                variant="outline"
                size="sm"
                type="button"
                (click)="store.retryBookings()"
              >
                Retry
              </button>
            </div>
          }
          @let visible = visibleRooms(rooms);
          @if (visible.length > 0) {
            <ul class="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-label="Rooms">
              @for (room of visible; track room.id) {
                <li>
                  <app-room-card
                    [room]="room"
                    [officeId]="office.id"
                    [status]="store.roomStatuses().get(room.id)"
                    [canManage]="store.canManageRooms()"
                    [facilities]="store.facilities()"
                    (book)="openBooking(room)"
                    (door)="openDoor(room)"
                    (edit)="openEditRoom(room)"
                    (remove)="deleteRoom(room)"
                  />
                </li>
              }
            </ul>
          } @else {
            <hlm-empty class="mt-10">
              <hlm-empty-header>
                <div hlmEmptyTitle>No rooms match</div>
                <div hlmEmptyDescription>No room matches all the filters you picked.</div>
              </hlm-empty-header>
              <hlm-empty-content>
                <button hlmBtn variant="outline" type="button" (click)="setFilters([])">
                  Clear filters
                </button>
              </hlm-empty-content>
            </hlm-empty>
          }
        }
      } @else {
        <app-office-skeleton [header]="false" />
      }
    } @else if (store.office() === null) {
      <hlm-empty class="mt-10">
        <hlm-empty-header>
          <div hlmEmptyTitle>Office not found</div>
          <div hlmEmptyDescription>
            It may have been deleted, or you're no longer one of its members.
          </div>
        </hlm-empty-header>
      </hlm-empty>
    } @else {
      <app-office-skeleton />
    }

    <app-office-form-dialog
      #officeDialog
      heading="Office settings"
      submitLabel="Save"
      [saveHandler]="saveOffice"
    />
    <app-room-form-dialog
      #roomDialog
      [heading]="editingRoom() ? 'Edit room' : 'New room'"
      [submitLabel]="editingRoom() ? 'Save' : 'Add room'"
      [saveHandler]="saveRoom"
      [facilities]="store.facilities()"
    />
    <app-office-facilities-dialog
      #facilitiesDialog
      [facilities]="store.facilities()"
      [saveHandler]="saveFacilities"
    />
    <app-room-door-dialog #doorDialog [officeId]="store.officeId()" [room]="doorRoom()" />
    <app-office-google-dialog
      #googleDialog
      [officeId]="store.officeId()"
      [google]="store.office()?.google"
      [rooms]="store.rooms()"
      [canConnect]="store.canManage()"
    />
    <app-booking-dialog
      #bookingDialog
      [roomName]="bookingRoom()?.name ?? 'room'"
      [timeZone]="store.timeZone()"
      [now]="store.now()"
      [people]="store.attendeeOptions()"
      [saveHandler]="bookRoom"
    />
    <app-office-members-dialog
      #membersDialog
      [members]="store.members()"
      [role]="store.role()"
      [currentUserId]="store.currentUserId()"
      [inviteHandler]="inviteMember"
      [removeHandler]="removeMember"
      [setRoleHandler]="setRole"
    />
  `,
})
export class OfficeView {
  protected readonly store = inject(OfficeStore);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  /* v8 ignore start -- Angular's viewChild signal getter is not tracked as invoked by V8 in tests @preserve */
  private readonly officeDialog = viewChild.required<OfficeFormDialog>('officeDialog');
  private readonly roomDialog = viewChild.required<RoomFormDialog>('roomDialog');
  private readonly bookingDialog = viewChild.required<BookingDialog>('bookingDialog');
  private readonly doorDialog = viewChild.required<RoomDoorDialog>('doorDialog');
  private readonly googleDialog = viewChild.required<OfficeGoogleDialog>('googleDialog');
  /* v8 ignore stop -- @preserve */

  /** Set after Google sends an admin back, until the office loads and its Google settings open. */
  private readonly openGoogleOnLoad = signal(false);

  constructor() {
    // Google sends an admin back here after they connect an account, saying how it went.
    const outcome = this.route.snapshot.queryParamMap.get('google');
    if (outcome) afterNextRender(() => void this.showGoogleOutcome(outcome));
    // The page has just loaded, so the office may not have yet. Until it has, the settings
    // would offer to connect an account rather than show the one just connected.
    effect(() => {
      if (this.openGoogleOnLoad() && this.store.office()) {
        this.openGoogleOnLoad.set(false);
        untracked(() => this.googleDialog().open());
      }
    });
  }

  private async showGoogleOutcome(outcome: string): Promise<void> {
    if (outcome === 'connected') {
      toast.success("Google account connected. Choose each room's calendar.");
      this.openGoogleOnLoad.set(true);
    } else {
      const errors: Record<string, string> = GOOGLE_CONNECT_ERRORS;
      toast.error(errors[outcome] ?? GOOGLE_CONNECT_ERRORS.error);
    }
    await this.router.navigate([], {
      queryParams: { google: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  protected readonly freeNow = FREE_NOW;
  /** The picked filters: {@link FREE_NOW} and facility keys. */
  protected readonly filters = signal<string[]>([]);

  /**
   * The picked filters that still apply to `rooms`: {@link FREE_NOW}, and the
   * facilities on offer. A facility no room has any more, such as one just
   * removed, no longer counts, so no hidden filter empties the list. A room
   * must match them all.
   */
  protected pickedFilters(rooms: Room[]): string[] {
    const offered = new Set(this.filterOptions(rooms).map(({ key }) => key));
    return this.filters().filter((filter) => filter === FREE_NOW || offered.has(filter));
  }

  /** Facilities worth filtering by: the ones at least one of `rooms` has. */
  protected filterOptions(rooms: Room[]): FacilityOption[] {
    const had = new Set(rooms.flatMap(facilityKeys));
    return this.store.facilityOptions().filter(({ key }) => had.has(key));
  }

  /** The `rooms` that match every picked filter. */
  protected visibleRooms(rooms: Room[]): Room[] {
    const filters = this.pickedFilters(rooms);
    const statuses = this.store.roomStatuses();
    return rooms.filter((room) => {
      const keys = facilityKeys(room);
      return filters.every((filter) =>
        filter === FREE_NOW ? statuses.get(room.id)?.tone === 'free' : keys.includes(filter),
      );
    });
  }

  /** The toggle group gives the picked values; with `type="multiple"`, always an array. */
  protected setFilters(value: unknown): void {
    this.filters.set(value as string[]);
  }

  protected readonly editingRoom = signal<Room | null>(null);
  protected readonly bookingRoom = signal<Room | null>(null);
  private readonly doorRoomId = signal<string | null>(null);
  /** Read from the live room list, so new and revoked display keys show straight away. */
  protected readonly doorRoom = computed(() =>
    this.store.rooms()?.find((room) => room.id === this.doorRoomId()),
  );

  protected openDoor(room: Room): void {
    this.doorRoomId.set(room.id);
    this.doorDialog().open();
  }

  protected openBooking(room: Room): void {
    this.bookingRoom.set(room);
    const today = this.store.today();
    const bookings = (this.store.todayBookings() ?? []).filter(({ roomId }) => roomId === room.id);
    const zone = this.store.timeZone();
    this.bookingDialog().open(
      draftSpan(suggestedSlot(today, today, this.store.now(), zone, bookings), zone),
    );
  }

  /** Only ever makes a booking: edits happen on the room's page. */
  protected readonly bookRoom = (booking: BookingRequest): Promise<string> =>
    this.store.bookRoom(this.bookingRoom()!.id, booking);

  protected openSettings(office: Office): void {
    this.officeDialog().open({ name: office.name, timeZone: office.timeZone });
  }

  protected openNewRoom(): void {
    this.editingRoom.set(null);
    this.roomDialog().open();
  }

  protected openEditRoom(room: Room): void {
    this.editingRoom.set(room);
    this.roomDialog().open({
      name: room.name,
      capacity: room.capacity,
      floor: room.floor,
      amenities: room.amenities,
      customFacilities: room.customFacilities ?? [],
      privacy: room.privacy,
      checkIn: room.checkIn,
      walkUp: room.walkUp,
    });
  }

  protected readonly saveOffice = (office: CreateOfficeInput): Promise<void> =>
    this.store.updateOffice(office);

  protected readonly saveRoom = (room: RoomSettingsInput): Promise<void> => {
    const editing = this.editingRoom();
    return editing ? this.store.updateRoom(editing.id, room) : this.store.createRoom(room);
  };

  protected readonly inviteMember = (email: string): Promise<string> =>
    this.store.inviteByEmail(email);

  protected readonly removeMember = (userId: string): Promise<void> =>
    this.store.removeMember(userId);

  protected readonly setRole = (userId: string, role: AssignableRole): Promise<void> =>
    this.store.setRole(userId, role);

  protected readonly saveFacilities = (changes: OfficeFacilityChanges): Promise<void> =>
    this.store.updateFacilities(changes);

  protected async deleteRoom(room: Room): Promise<void> {
    try {
      await this.store.deleteRoom(room.id);
    } catch {
      toast.error(`Couldn't delete "${room.name}". Please try again.`);
    }
  }

  protected async deleteOffice(office: Office): Promise<void> {
    try {
      await this.store.deleteOffice();
    } catch {
      toast.error(`Couldn't delete "${office.name}". Please try again.`);
      return;
    }
    await this.router.navigate(['/rooms']);
  }

  protected async leaveOffice(office: Office): Promise<void> {
    try {
      await this.store.leaveOffice();
    } catch {
      toast.error(`Couldn't leave "${office.name}". Please try again.`);
      return;
    }
    await this.router.navigate(['/rooms']);
  }
}
