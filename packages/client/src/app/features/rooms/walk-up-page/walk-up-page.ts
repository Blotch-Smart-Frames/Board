import {
  Component,
  DestroyRef,
  LOCALE_ID,
  computed,
  inject,
  resource,
  signal,
} from '@angular/core';
import { FormField, form, maxLength } from '@angular/forms/signals';
import { ActivatedRoute, Router } from '@angular/router';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { AuthStore } from '../../../core/auth/auth.store';
import { bookingErrorMessage } from '../../../core/services/rooms-booking.service';
import { RoomsWalkUpService, type DoorLink } from '../../../core/services/rooms-walk-up.service';
import { HoldToConfirm } from '../../../shared/components/hold-to-confirm/hold-to-confirm';
import type { WalkUpBooking, WalkUpStatus } from '../../../shared/types/board';
import { timeFormatter } from '../data/room-time';

/** How often the page fetches the room's status again while it's open. */
export const WALK_UP_REFRESH_MS = 30_000;
/** Names given at the door are cut to this length by the functions too. */
const MAX_NAME_LENGTH = 40;

const TONE_CLASSES = {
  free: 'bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-50',
  busy: 'bg-rose-100 text-rose-950 dark:bg-rose-950 dark:text-rose-50',
  'check-in': 'bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-50',
} as const;

const doorTokenKey = (officeId: string, roomId: string) => `board.doorToken:${officeId}/${roomId}`;

/*
 * A browser can refuse session storage (when storage is blocked, say), and
 * then throws. The page works without it: the token stays in memory, and only
 * a reload needs the QR code scanned again.
 */
function saveToken(key: string, token: string): void {
  try {
    sessionStorage.setItem(key, token);
  } catch {
    // Kept in memory only.
  }
}

function savedToken(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * The page behind a room's QR code, made for phones: what's on, and buttons
 * to book the room now, check in, or extend or end a meeting booked here.
 * It works without signing in. The QR code's token is kept in session storage
 * and taken out of the address bar, so it isn't shared by copying the URL.
 */
@Component({
  selector: 'app-walk-up-page',
  imports: [HlmButton, HlmFieldImports, HlmInput, HlmSpinner, HoldToConfirm, FormField],
  template: `
    <div class="mx-auto flex min-h-dvh max-w-md flex-col gap-6 p-6">
      @if (!link()) {
        <p class="mt-10 text-center">Scan the QR code by the room to open its page.</p>
      } @else if (status.hasValue()) {
        @let room = status.value();
        <header>
          <h1 class="text-3xl font-semibold">{{ room.room.name }}</h1>
          <p class="text-muted-foreground text-sm">
            Seats {{ room.room.capacity }}
            @if (room.room.floor) {
              · {{ room.room.floor }}
            }
          </p>
        </header>

        <section class="rounded-xl p-6" [class]="toneClass()" aria-live="polite">
          <p class="text-2xl font-bold">{{ headline() }}</p>
          @if (current(); as meeting) {
            <p class="mt-2">{{ describe(meeting) }}</p>
            <p class="text-sm opacity-80">{{ span(meeting) }}</p>
            @if (meeting.agenda.length > 0) {
              <ol class="mt-3 list-decimal pl-5 text-sm" aria-label="Agenda">
                @for (item of meeting.agenda; track $index) {
                  <li>{{ item }}</li>
                }
              </ol>
            }
          }
        </section>

        @if (actionError()) {
          <p class="text-destructive text-sm" role="alert">{{ actionError() }}</p>
        }

        @if (checkInMeeting(); as meeting) {
          <button
            hlmBtn
            size="lg"
            type="button"
            [disabled]="busy()"
            (click)="change('checkIn', meeting)"
          >
            Check in to {{ describe(meeting) }}
          </button>
        }

        @if (current(); as meeting) {
          @if (meeting.walkUp) {
            <div class="grid grid-cols-2 gap-2">
              <button
                hlmBtn
                variant="outline"
                size="lg"
                type="button"
                [disabled]="busy()"
                (click)="change('extend', meeting)"
              >
                Extend 15 minutes
              </button>
              <button
                hlmBtn
                variant="outline"
                size="lg"
                type="button"
                class="relative isolate overflow-hidden"
                [disabled]="busy()"
                appHoldToConfirm
                (confirmed)="change('end', meeting)"
              >
                <span
                  class="hold-to-confirm-fill bg-destructive/25 dark:bg-destructive/35 absolute inset-0 -z-10"
                  aria-hidden="true"
                ></span>
                Hold to end now
              </button>
            </div>
          }
        }

        @if (room.bookOptions.length > 0) {
          <section class="flex flex-col gap-3" aria-labelledby="book-now-heading">
            <h2 id="book-now-heading" class="text-lg font-semibold">Book it now</h2>
            @if (!authStore.isAuthenticated()) {
              <div hlmField>
                <label hlmFieldLabel for="walk-up-name">Your name (optional)</label>
                <input hlmInput id="walk-up-name" autocomplete="name" [formField]="nameForm.name" />
              </div>
            }
            <div class="grid grid-cols-2 gap-2">
              @for (minutes of room.bookOptions; track minutes) {
                <button
                  hlmBtn
                  variant="outline"
                  size="lg"
                  type="button"
                  [disabled]="busy()"
                  (click)="book(minutes)"
                >
                  {{ minutes }} minutes
                </button>
              }
            </div>
          </section>
        } @else if (room.signInToBook) {
          @if (authStore.isAuthenticated()) {
            <!-- Signed in, but without a role that books rooms in the office's organization: signing in again won't help. -->
            <p class="text-sm">
              Only people in this office's organization whose role books rooms can book this room
              here.
            </p>
          } @else {
            <section class="flex flex-col gap-3">
              <p class="text-sm">Sign in with your Board account to book this room.</p>
              <button hlmBtn variant="outline" type="button" (click)="signIn()">Sign in</button>
            </section>
          }
        }

        <section class="flex flex-col gap-2" aria-labelledby="later-heading">
          <h2 id="later-heading" class="text-lg font-semibold">Later today</h2>
          @if (later().length > 0) {
            <ul class="divide-border flex flex-col divide-y">
              @for (meeting of later(); track meeting.id) {
                <li class="flex justify-between gap-3 py-2 text-sm">
                  <span class="truncate">{{ describe(meeting) }}</span>
                  <span class="text-muted-foreground shrink-0">{{ span(meeting) }}</span>
                </li>
              }
            </ul>
          } @else {
            <p class="text-muted-foreground text-sm">Nothing else is booked today.</p>
          }
        </section>

        <p class="text-muted-foreground mt-auto text-xs">Updated {{ time()(room.now) }}</p>
      } @else if (status.error(); as error) {
        <div class="mt-10 flex flex-col items-center gap-4 text-center">
          <p role="alert">{{ errorMessage(error) }}</p>
          <button hlmBtn variant="outline" type="button" (click)="status.reload()">
            Try again
          </button>
        </div>
      } @else {
        <hlm-spinner class="mx-auto mt-10 size-6" />
      }
    </div>
  `,
})
export class WalkUpPage {
  protected readonly authStore = inject(AuthStore);
  private readonly walkUp = inject(RoomsWalkUpService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly locale = inject(LOCALE_ID);

  protected readonly link = signal<DoorLink | null>(this.readLink());

  protected readonly status = resource({
    params: () => {
      const link = this.link();
      // Signing in changes what the page offers (booking for members only).
      return link ? { link, uid: this.authStore.user()?.uid ?? null } : undefined;
    },
    loader: ({ params }) => this.walkUp.status(params.link),
  });

  protected readonly nameModel = signal({ name: '' });
  protected readonly nameForm = form(this.nameModel, (path) => {
    maxLength(path.name, MAX_NAME_LENGTH);
  });
  protected readonly busy = signal(false);
  protected readonly actionError = signal<string | null>(null);

  /** The latest status. Only read while the page shows one, so it's always there. */
  private readonly latest = computed(() => this.status.value() as WalkUpStatus);
  protected readonly time = computed(() => timeFormatter(this.locale, this.latest().room.timeZone));
  protected readonly current = computed(() => this.meetingAt(this.latest().current));
  protected readonly checkInMeeting = computed(() => this.meetingAt(this.latest().checkIn));
  protected readonly later = computed(() => {
    const { bookings, current } = this.latest();
    return bookings.filter((_, index) => index !== current);
  });
  protected readonly toneClass = computed(() => TONE_CLASSES[this.latest().status]);
  protected readonly headline = computed(() => {
    const { status, until } = this.latest();
    const time = this.time();
    if (until === null) return 'Free for the rest of today';
    switch (status) {
      case 'free':
        return `Free until ${time(until)}`;
      case 'busy':
        return `Busy until ${time(until)}`;
      case 'check-in':
        return `Check in by ${time(until)}`;
    }
  });

  constructor() {
    const timer = setInterval(() => {
      if (this.status.hasValue()) this.status.reload();
    }, WALK_UP_REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  /**
   * The door link from the route. A token in the address is saved for the
   * session and removed from the address bar; reloading the page reads it back.
   */
  private readLink(): DoorLink | null {
    const params = this.route.snapshot.paramMap;
    const officeId = params.get('officeId') as string;
    const roomId = params.get('roomId') as string;
    const key = doorTokenKey(officeId, roomId);
    const fromUrl = this.route.snapshot.queryParamMap.get('t');
    if (fromUrl) {
      saveToken(key, fromUrl);
      void this.router.navigate([], {
        relativeTo: this.route,
        queryParams: { t: null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
    }
    const token = fromUrl ?? savedToken(key);
    return token ? { officeId, roomId, token } : null;
  }

  private meetingAt(index: number | null): WalkUpBooking | null {
    return index === null ? null : (this.latest().bookings[index] as WalkUpBooking);
  }

  /** What a meeting is, as far as the room's privacy setting lets the page say. */
  protected describe(meeting: WalkUpBooking): string {
    if (meeting.title && meeting.organizer) return `${meeting.title} · ${meeting.organizer}`;
    return meeting.title ?? meeting.organizer ?? 'Booked';
  }

  protected span(meeting: WalkUpBooking): string {
    const time = this.time();
    return `${time(meeting.start)} – ${time(meeting.end)}`;
  }

  protected errorMessage(error: unknown): string {
    return bookingErrorMessage(error);
  }

  private async act(action: (link: DoorLink) => Promise<unknown>): Promise<void> {
    this.busy.set(true);
    this.actionError.set(null);
    try {
      await action(this.link() as DoorLink);
      this.status.reload();
    } catch (err) {
      this.actionError.set(bookingErrorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }

  protected book(minutes: number): Promise<void> {
    const name = this.authStore.isAuthenticated() ? undefined : this.nameModel().name.trim();
    return this.act((link) => this.walkUp.book(link, minutes, name || undefined));
  }

  protected change(action: 'checkIn' | 'extend' | 'end', meeting: WalkUpBooking): Promise<void> {
    return this.act((link) => this.walkUp.change(link, action, meeting.id));
  }

  protected async signIn(): Promise<void> {
    try {
      await this.authStore.login();
    } catch (err) {
      // Closing the sign-in popup lands here; the page is still usable.
      console.warn('Sign-in from the walk-up page failed:', err);
    }
  }
}
