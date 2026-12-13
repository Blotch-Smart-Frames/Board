import { Service, inject } from '@angular/core';
import {
  reauthenticateWithPopup,
  signInWithPopup,
  signOut as firebaseSignOut,
  GoogleAuthProvider,
  type User,
} from 'firebase/auth';
import { GOOGLE_CONFIG } from '../config/google.config';
import {
  FIREBASE_AUTH,
  GOOGLE_AUTH_PROVIDER,
  GOOGLE_CALENDAR_PROVIDER,
} from '../firebase/firebase.config';

/** A Google Calendar access token, and when it stops working, in ms since the epoch. */
export type CalendarAccess = { accessToken: string; expiresAt: number };

/**
 * Why Google didn't give calendar access: its window was closed or the request
 * declined (`cancelled`), the browser blocked the window (`blocked`), another
 * Google account was chosen (`account`), the calendar box was left unchecked
 * (`scopes`), or something else went wrong (`error`).
 */
export type CalendarAccessFailure = 'cancelled' | 'blocked' | 'account' | 'scopes' | 'error';

export class CalendarAccessError extends Error {
  constructor(readonly reason: CalendarAccessFailure) {
    super(`Google Calendar access wasn't given (${reason})`);
    this.name = 'CalendarAccessError';
  }
}

/** Firebase's popup error codes, by what they mean for the person. */
const POPUP_FAILURES: Partial<Record<string, CalendarAccessFailure>> = {
  'auth/popup-closed-by-user': 'cancelled',
  'auth/cancelled-popup-request': 'cancelled',
  'auth/user-cancelled': 'cancelled',
  'auth/popup-blocked': 'blocked',
  'auth/user-mismatch': 'account',
};

const TOKEN_INFO_URL = 'https://www.googleapis.com/oauth2/v3/tokeninfo';

@Service()
export class AuthService {
  private readonly auth = inject(FIREBASE_AUTH);
  private readonly googleProvider = inject(GOOGLE_AUTH_PROVIDER);
  private readonly calendarProvider = inject(GOOGLE_CALENDAR_PROVIDER);

  async signInWithGoogle(): Promise<User> {
    const result = await signInWithPopup(this.auth, this.googleProvider);
    return result.user;
  }

  /**
   * Asks Google, in a popup, to let Board see and edit the signed-in person's
   * calendar events. Call it straight from a click: browsers block popups
   * that don't follow one.
   *
   * Using reauthenticateWithPopup, rather than signing in again, keeps the same
   * Firebase user, and fails with `account` if another Google account is chosen.
   */
  async requestCalendarAccess(): Promise<CalendarAccess> {
    const user = this.auth.currentUser;
    if (!user) throw new CalendarAccessError('error');
    this.calendarProvider.setCustomParameters(user.email ? { login_hint: user.email } : {});

    let accessToken: string | undefined;
    try {
      const result = await reauthenticateWithPopup(user, this.calendarProvider);
      accessToken = GoogleAuthProvider.credentialFromResult(result)?.accessToken;
    } catch (error) {
      throw new CalendarAccessError(
        POPUP_FAILURES[(error as { code?: string }).code ?? ''] ?? 'error',
      );
    }
    if (!accessToken) throw new CalendarAccessError('error');

    // Google's consent screen lets people uncheck a scope, and the token
    // doesn't say which ones it carries, so ask Google.
    const { scope = '', expires_in } = await this.tokenInfo(accessToken);
    const granted = scope.split(' ');
    if (!GOOGLE_CONFIG.scopes.every((wanted) => granted.includes(wanted))) {
      throw new CalendarAccessError('scopes');
    }
    return { accessToken, expiresAt: Date.now() + Number(expires_in) * 1000 };
  }

  async signOut(): Promise<void> {
    await firebaseSignOut(this.auth);
  }

  private async tokenInfo(accessToken: string): Promise<{ scope?: string; expires_in?: string }> {
    try {
      // POSTed, so the token stays out of URLs.
      const response = await fetch(TOKEN_INFO_URL, {
        method: 'POST',
        body: new URLSearchParams({ access_token: accessToken }),
      });
      if (!response.ok) throw new Error(`Google's token info: ${response.status}`);
      return await response.json();
    } catch {
      throw new CalendarAccessError('error');
    }
  }
}
