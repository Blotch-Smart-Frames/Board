import { TestBed } from '@angular/core/testing';
import {
  reauthenticateWithPopup,
  signInWithPopup,
  signOut,
  GoogleAuthProvider,
} from 'firebase/auth';
import {
  FIREBASE_AUTH,
  GOOGLE_AUTH_PROVIDER,
  GOOGLE_CALENDAR_PROVIDER,
} from '../firebase/firebase.config';
import { AuthService, CalendarAccessError } from './auth.service';

vi.mock('firebase/auth', () => ({
  signInWithPopup: vi.fn(),
  reauthenticateWithPopup: vi.fn(),
  signOut: vi.fn(),
  GoogleAuthProvider: { credentialFromResult: vi.fn() },
}));

const EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events';

function tokenInfo(body: Record<string, unknown>, ok = true): Response {
  return { ok, json: () => Promise.resolve(body) } as Response;
}

describe('AuthService', () => {
  let service: AuthService;
  let fetchMock: ReturnType<typeof vi.fn>;
  const user = { uid: 'u1', email: 'ada@example.com' };
  const fakeAuth: { name: string; currentUser: typeof user | null } = {
    name: 'fake-auth',
    currentUser: user,
  };
  const fakeProvider = { name: 'fake-provider' };
  const fakeCalendarProvider = { name: 'fake-calendar-provider', setCustomParameters: vi.fn() };

  beforeEach(() => {
    vi.clearAllMocks();
    fakeAuth.currentUser = user;
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    TestBed.configureTestingModule({
      providers: [
        { provide: FIREBASE_AUTH, useValue: fakeAuth },
        { provide: GOOGLE_AUTH_PROVIDER, useValue: fakeProvider },
        { provide: GOOGLE_CALENDAR_PROVIDER, useValue: fakeCalendarProvider },
      ],
    });
    service = TestBed.inject(AuthService);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe('signInWithGoogle', () => {
    it('signs in with the injected auth and sign-in provider, and returns the user', async () => {
      vi.mocked(signInWithPopup).mockResolvedValue({ user } as never);

      const result = await service.signInWithGoogle();

      expect(signInWithPopup).toHaveBeenCalledWith(fakeAuth, fakeProvider);
      expect(result).toBe(user);
    });
  });

  describe('requestCalendarAccess', () => {
    function grant(accessToken: string | undefined): void {
      vi.mocked(reauthenticateWithPopup).mockResolvedValue({ user } as never);
      vi.mocked(GoogleAuthProvider.credentialFromResult).mockReturnValue(
        (accessToken ? { accessToken } : null) as never,
      );
    }

    it('asks the signed-in account for calendar access in a popup, and returns the token and when it ends', async () => {
      vi.useFakeTimers({ now: new Date('2026-12-13T10:00:00Z') });
      grant('gcal-token');
      fetchMock.mockResolvedValue(
        tokenInfo({ scope: `openid ${EVENTS_SCOPE}`, expires_in: '3599' }),
      );

      const access = await service.requestCalendarAccess();

      expect(fakeCalendarProvider.setCustomParameters).toHaveBeenCalledWith({
        login_hint: 'ada@example.com',
      });
      expect(reauthenticateWithPopup).toHaveBeenCalledWith(user, fakeCalendarProvider);
      expect(access).toEqual({
        accessToken: 'gcal-token',
        expiresAt: new Date('2026-12-13T10:59:59Z').getTime(),
      });
    });

    it('reads the granted scopes from Google without putting the token in the URL', async () => {
      grant('gcal-token');
      fetchMock.mockResolvedValue(tokenInfo({ scope: EVENTS_SCOPE, expires_in: '3599' }));

      await service.requestCalendarAccess();

      const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://www.googleapis.com/oauth2/v3/tokeninfo');
      expect(options.method).toBe('POST');
      expect(String(options.body)).toBe('access_token=gcal-token');
    });

    it("fails with 'scopes' when the calendar box was left unchecked on Google's consent screen", async () => {
      grant('gcal-token');
      fetchMock.mockResolvedValue(tokenInfo({ scope: 'openid email profile', expires_in: '3599' }));

      await expect(service.requestCalendarAccess()).rejects.toEqual(
        new CalendarAccessError('scopes'),
      );
    });

    it("fails with 'error' when Google gives back no access token", async () => {
      grant(undefined);

      await expect(service.requestCalendarAccess()).rejects.toEqual(
        new CalendarAccessError('error'),
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("fails with 'error' when Google can't say what the token allows", async () => {
      grant('gcal-token');
      fetchMock.mockResolvedValue(tokenInfo({ error_description: 'Invalid Value' }, false));

      await expect(service.requestCalendarAccess()).rejects.toEqual(
        new CalendarAccessError('error'),
      );
    });

    it.each([
      ['auth/popup-closed-by-user', 'cancelled'],
      ['auth/cancelled-popup-request', 'cancelled'],
      ['auth/user-cancelled', 'cancelled'],
      ['auth/popup-blocked', 'blocked'],
      ['auth/user-mismatch', 'account'],
      ['auth/network-request-failed', 'error'],
    ])('turns the popup failure %s into %s', async (code, reason) => {
      vi.mocked(reauthenticateWithPopup).mockRejectedValue(
        Object.assign(new Error(code), { code }),
      );

      await expect(service.requestCalendarAccess()).rejects.toEqual(
        new CalendarAccessError(reason as CalendarAccessError['reason']),
      );
    });

    it("fails with 'error' when the popup fails without a Firebase error code", async () => {
      vi.mocked(reauthenticateWithPopup).mockRejectedValue(new Error('boom'));

      await expect(service.requestCalendarAccess()).rejects.toEqual(
        new CalendarAccessError('error'),
      );
    });

    it("leaves the account to Google when the user has no email, and fails with 'error' when nobody's signed in", async () => {
      fakeAuth.currentUser = { uid: 'u1', email: null as unknown as string };
      grant('gcal-token');
      fetchMock.mockResolvedValue(tokenInfo({ scope: EVENTS_SCOPE, expires_in: '3599' }));

      await service.requestCalendarAccess();
      expect(fakeCalendarProvider.setCustomParameters).toHaveBeenCalledWith({});

      fakeAuth.currentUser = null;
      await expect(service.requestCalendarAccess()).rejects.toEqual(
        new CalendarAccessError('error'),
      );
    });
  });

  describe('signOut', () => {
    it('signs out of the injected auth instance', async () => {
      vi.mocked(signOut).mockResolvedValue(undefined);

      await service.signOut();

      expect(signOut).toHaveBeenCalledWith(fakeAuth);
    });
  });
});
