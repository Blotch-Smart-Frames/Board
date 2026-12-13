import { TestBed } from '@angular/core/testing';
import { onAuthStateChanged } from 'firebase/auth';
import { FIREBASE_AUTH } from '../firebase/firebase.config';
import { AuthService, CalendarAccessError } from './auth.service';
import { UserService } from '../services/user.service';
import { CalendarService } from '../services/calendar.service';
import { AuthStore } from './auth.store';

type AuthCallback = (user: unknown) => void;

vi.mock('firebase/auth', () => ({
  onAuthStateChanged: vi.fn(),
}));

describe('AuthStore', () => {
  let authService: {
    signInWithGoogle: ReturnType<typeof vi.fn>;
    requestCalendarAccess: ReturnType<typeof vi.fn>;
    signOut: ReturnType<typeof vi.fn>;
  };
  let userService: { syncUserProfile: ReturnType<typeof vi.fn> };
  let calendarService: { setAccessToken: ReturnType<typeof vi.fn> };
  let authCallback: AuthCallback;
  let fakeAuth: { currentUser: { uid: string } | null };

  beforeEach(() => {
    vi.clearAllMocks();
    fakeAuth = { currentUser: { uid: 'u1' } };
    authService = {
      signInWithGoogle: vi.fn(),
      requestCalendarAccess: vi.fn(),
      signOut: vi.fn().mockResolvedValue(undefined),
    };
    userService = { syncUserProfile: vi.fn().mockResolvedValue(undefined) };
    calendarService = { setAccessToken: vi.fn() };

    vi.mocked(onAuthStateChanged).mockImplementation((_auth: unknown, callback: unknown) => {
      authCallback = callback as AuthCallback;
      return vi.fn();
    });

    TestBed.configureTestingModule({
      providers: [
        { provide: FIREBASE_AUTH, useValue: fakeAuth },
        { provide: AuthService, useValue: authService },
        { provide: UserService, useValue: userService },
        { provide: CalendarService, useValue: calendarService },
      ],
    });
  });

  it('is not ready until Firebase fires its first auth-state callback', () => {
    const store = TestBed.inject(AuthStore);
    TestBed.flushEffects();

    expect(store.isAuthReady()).toBe(false);
    expect(store.isAuthenticated()).toBe(false);

    authCallback(null);

    expect(store.isAuthReady()).toBe(true);
    expect(store.isAuthenticated()).toBe(false);
  });

  it('reflects a signed-in user once the callback fires with one', () => {
    const store = TestBed.inject(AuthStore);
    TestBed.flushEffects();

    authCallback({ uid: 'u1' });

    expect(store.isAuthenticated()).toBe(true);
    expect(store.user()).toEqual({ uid: 'u1' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('login', () => {
    it('syncs the profile, and gives CalendarService nothing: sign-in asks for no calendar access', async () => {
      const store = TestBed.inject(AuthStore);
      const user = { uid: 'u1' };
      authService.signInWithGoogle.mockResolvedValue(user);

      await store.login();

      expect(userService.syncUserProfile).toHaveBeenCalledWith(user);
      expect(calendarService.setAccessToken).not.toHaveBeenCalled();
      expect(store.hasCalendarAccess()).toBe(false);
    });
  });

  describe('requestCalendarAccess', () => {
    it('hands the token to CalendarService, and counts as access until a minute before it ends', async () => {
      vi.useFakeTimers({ now: new Date('2026-12-13T10:00:00Z') });
      const store = TestBed.inject(AuthStore);
      authService.requestCalendarAccess.mockResolvedValue({
        accessToken: 'gcal-token',
        expiresAt: new Date('2026-12-13T11:00:00Z').getTime(),
      });

      await store.requestCalendarAccess();

      expect(calendarService.setAccessToken).toHaveBeenCalledWith('gcal-token');
      expect(store.hasCalendarAccess()).toBe(true);

      vi.setSystemTime(new Date('2026-12-13T10:58:59Z'));
      expect(store.hasCalendarAccess()).toBe(true);

      vi.setSystemTime(new Date('2026-12-13T10:59:00Z'));
      expect(store.hasCalendarAccess()).toBe(false);
    });

    it.each([
      ['the person signed out', null],
      ['someone else signed in', { uid: 'u2' }],
    ])(
      "drops a grant that finishes after %s, so it can't reach the next person",
      async (_, currentUser) => {
        const store = TestBed.inject(AuthStore);
        let grant!: (access: { accessToken: string; expiresAt: number }) => void;
        authService.requestCalendarAccess.mockReturnValue(
          new Promise((resolve) => (grant = resolve)),
        );

        const request = store.requestCalendarAccess();
        await store.logout();
        fakeAuth.currentUser = currentUser;
        grant({ accessToken: 'u1-token', expiresAt: Date.now() + 3_600_000 });

        await expect(request).rejects.toEqual(new CalendarAccessError('cancelled'));
        expect(calendarService.setAccessToken).not.toHaveBeenCalledWith('u1-token');
        expect(store.hasCalendarAccess()).toBe(false);
      },
    );

    it('passes on a refusal, and keeps no access', async () => {
      const store = TestBed.inject(AuthStore);
      const refusal = new Error('cancelled');
      authService.requestCalendarAccess.mockRejectedValue(refusal);

      await expect(store.requestCalendarAccess()).rejects.toBe(refusal);

      expect(calendarService.setAccessToken).not.toHaveBeenCalled();
      expect(store.hasCalendarAccess()).toBe(false);
    });
  });

  describe('when someone else signs in, or nobody is', () => {
    async function grantAsU1(): Promise<AuthStore> {
      const store = TestBed.inject(AuthStore);
      TestBed.flushEffects();
      authCallback({ uid: 'u1' });
      TestBed.flushEffects();
      authService.requestCalendarAccess.mockResolvedValue({
        accessToken: 'u1-token',
        expiresAt: Date.now() + 3_600_000,
      });
      await store.requestCalendarAccess();
      return store;
    }

    it.each([
      ['a sign-out in another tab', null],
      ['another person signing in', { uid: 'u2' }],
    ])('drops calendar access after %s, which never calls logout()', async (_, user) => {
      const store = await grantAsU1();

      authCallback(user);
      TestBed.flushEffects();

      expect(calendarService.setAccessToken).toHaveBeenLastCalledWith(null);
      expect(store.hasCalendarAccess()).toBe(false);
      expect(authService.signOut).not.toHaveBeenCalled();
    });

    it('keeps calendar access while the same person stays signed in', async () => {
      const store = await grantAsU1();

      authCallback({ uid: 'u1' });
      TestBed.flushEffects();

      expect(calendarService.setAccessToken).toHaveBeenLastCalledWith('u1-token');
      expect(store.hasCalendarAccess()).toBe(true);
    });
  });

  describe('logout', () => {
    it("signs out and drops the calendar token, so the next person to sign in can't use it", async () => {
      const store = TestBed.inject(AuthStore);
      authService.requestCalendarAccess.mockResolvedValue({
        accessToken: 'gcal-token',
        expiresAt: Date.now() + 3_600_000,
      });
      await store.requestCalendarAccess();

      await store.logout();

      expect(authService.signOut).toHaveBeenCalled();
      expect(calendarService.setAccessToken).toHaveBeenLastCalledWith(null);
      expect(store.hasCalendarAccess()).toBe(false);
    });
  });
});
