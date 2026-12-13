import { Service, inject, computed, effect } from '@angular/core';
import { FIREBASE_AUTH } from '../firebase/firebase.config';
import { authStateSignal } from '../interop/signal-interop';
import { AuthService, CalendarAccessError } from './auth.service';
import { UserService } from '../services/user.service';
import { CalendarService } from '../services/calendar.service';

/** How long before Google's expiry a calendar token stops counting, so a sync started now doesn't fail halfway. */
const CALENDAR_ACCESS_MARGIN_MS = 60_000;

/**
 * Live auth state plus the login/logout actions. Unlike BoardStore this is a
 * true app-wide singleton (one signed-in user per session), so it's a root
 * @Service() rather than route-scoped.
 */
@Service()
export class AuthStore {
  private readonly auth = inject(FIREBASE_AUTH);
  private readonly authService = inject(AuthService);
  private readonly userService = inject(UserService);
  private readonly calendarService = inject(CalendarService);

  /** When CalendarService's token stops working, in ms since the epoch; 0 without one. */
  private calendarAccessExpiresAt = 0;
  /** Who gave CalendarService's token; null without one. */
  private calendarAccessUid: string | null = null;

  readonly user = authStateSignal(this.auth);

  readonly isAuthReady = computed(() => this.user() !== undefined);
  readonly isAuthenticated = computed(() => !!this.user());

  constructor() {
    // Calendar access belongs to the person who gave it. Drop it once anyone
    // else, or nobody, is signed in: a sign-out in another tab reaches this
    // tab only through Firebase's auth state, never through logout().
    effect(() => {
      const uid = this.user()?.uid;
      if (this.calendarAccessUid && uid !== this.calendarAccessUid) this.dropCalendarAccess();
    });
  }

  /**
   * Signs in with Google. It asks for no calendar access: that's asked for
   * only when someone turns on a task's calendar sync.
   */
  async login(): Promise<void> {
    const user = await this.authService.signInWithGoogle();
    await this.userService.syncUserProfile(user);
  }

  /** Whether Board can reach the person's Google Calendar right now. */
  hasCalendarAccess(): boolean {
    return Date.now() < this.calendarAccessExpiresAt - CALENDAR_ACCESS_MARGIN_MS;
  }

  /**
   * Asks Google for access to the person's calendar events, in a popup, and
   * hands the token to CalendarService. Call it straight from a click.
   * Rejects with a CalendarAccessError when access isn't given.
   */
  async requestCalendarAccess(): Promise<void> {
    const uid = this.auth.currentUser?.uid;
    const { accessToken, expiresAt } = await this.authService.requestCalendarAccess();
    // Google's window stays open beside Board, so the person may have signed
    // out, here or in another tab, before it finished. The token is theirs:
    // never hand it to whoever is signed in now.
    if (!uid || this.auth.currentUser?.uid !== uid) throw new CalendarAccessError('cancelled');
    this.calendarService.setAccessToken(accessToken);
    this.calendarAccessExpiresAt = expiresAt;
    this.calendarAccessUid = uid;
  }

  async logout(): Promise<void> {
    await this.authService.signOut();
    this.dropCalendarAccess();
  }

  private dropCalendarAccess(): void {
    this.calendarService.setAccessToken(null);
    this.calendarAccessExpiresAt = 0;
    this.calendarAccessUid = null;
  }
}
