import { TestBed } from '@angular/core/testing';
import {
  FIREBASE_APP,
  FIREBASE_AUTH,
  FIREBASE_EMULATORS,
  FIREBASE_FUNCTIONS,
  FIRESTORE_DB,
  FIREBASE_STORAGE,
  GOOGLE_AUTH_PROVIDER,
  GOOGLE_CALENDAR_PROVIDER,
} from './firebase.config';

// The real Firebase SDK boots the network stack in the token factories, which
// would blow up in a jsdom environment. Every factory is stubbed so we can
// confirm the tokens exist, are unique, and can be resolved from the injector.
vi.mock('firebase/app', () => ({
  initializeApp: vi.fn(() => ({ name: 'test-app' })),
}));

vi.mock('firebase/auth', () => {
  class MockGoogleAuthProvider {
    readonly scopes: string[] = [];
    addScope(scope: string): void {
      this.scopes.push(scope);
    }
  }
  return {
    connectAuthEmulator: vi.fn(),
    getAuth: vi.fn(() => ({ mock: 'auth' })),
    setPersistence: vi.fn(),
    browserLocalPersistence: { type: 'LOCAL' },
    GoogleAuthProvider: MockGoogleAuthProvider,
  };
});

vi.mock('firebase/firestore', () => ({
  connectFirestoreEmulator: vi.fn(),
  getFirestore: vi.fn(() => ({ mock: 'firestore' })),
}));

vi.mock('firebase/functions', () => ({
  connectFunctionsEmulator: vi.fn(),
  getFunctions: vi.fn(() => ({ mock: 'functions' })),
}));

vi.mock('firebase/storage', () => ({
  connectStorageEmulator: vi.fn(),
  getStorage: vi.fn(() => ({ mock: 'storage' })),
}));

const EMULATORS = {
  auth: { host: '127.0.0.1', port: 9180 },
  firestore: { host: '127.0.0.1', port: 8180 },
  storage: { host: '127.0.0.1', port: 9181 },
  functions: { host: '127.0.0.1', port: 5181 },
};

describe('firebase config injection tokens', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({});
  });

  it('uses the real project, not the emulators, outside the e2e build', async () => {
    expect(TestBed.inject(FIREBASE_EMULATORS)).toBeNull();
    TestBed.inject(FIREBASE_AUTH);
    TestBed.inject(FIRESTORE_DB);
    TestBed.inject(FIREBASE_STORAGE);
    TestBed.inject(FIREBASE_FUNCTIONS);

    const { connectAuthEmulator } = await import('firebase/auth');
    const { connectFirestoreEmulator } = await import('firebase/firestore');
    const { connectStorageEmulator } = await import('firebase/storage');
    const { connectFunctionsEmulator } = await import('firebase/functions');
    expect(connectAuthEmulator).not.toHaveBeenCalled();
    expect(connectFirestoreEmulator).not.toHaveBeenCalled();
    expect(connectStorageEmulator).not.toHaveBeenCalled();
    expect(connectFunctionsEmulator).not.toHaveBeenCalled();
  });

  it('provides a Firebase app instance from FIREBASE_APP', () => {
    expect(TestBed.inject(FIREBASE_APP)).toEqual({ name: 'test-app' });
  });

  it('provides a Firestore instance built off the app', () => {
    expect(TestBed.inject(FIRESTORE_DB)).toEqual({ mock: 'firestore' });
  });

  it('provides an Auth instance and applies local persistence', async () => {
    const auth = TestBed.inject(FIREBASE_AUTH);
    expect(auth).toEqual({ mock: 'auth' });
    const { setPersistence, browserLocalPersistence } = await import('firebase/auth');
    expect(setPersistence).toHaveBeenCalledWith(auth, browserLocalPersistence);
  });

  it('provides a Storage instance', () => {
    expect(TestBed.inject(FIREBASE_STORAGE)).toEqual({ mock: 'storage' });
  });

  it('provides a Functions instance pinned to us-central1', async () => {
    expect(TestBed.inject(FIREBASE_FUNCTIONS)).toEqual({ mock: 'functions' });
    const { getFunctions } = await import('firebase/functions');
    expect(getFunctions).toHaveBeenCalledWith(expect.anything(), 'us-central1');
  });

  it("signs in with only Google's default scopes, so sign-in asks for nothing sensitive", () => {
    const provider = TestBed.inject(GOOGLE_AUTH_PROVIDER) as unknown as { scopes: string[] };
    expect(provider.scopes).toEqual([]);
  });

  it('provides a separate GoogleAuthProvider that asks for calendar events alone', () => {
    const provider = TestBed.inject(GOOGLE_CALENDAR_PROVIDER) as unknown as { scopes: string[] };
    expect(provider.scopes).toEqual(['https://www.googleapis.com/auth/calendar.events']);
  });
});

describe('firebase config injection tokens, with emulators', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [{ provide: FIREBASE_EMULATORS, useValue: EMULATORS }],
    });
  });

  it('points Auth at its emulator before setting persistence, without the warning banner', async () => {
    const auth = TestBed.inject(FIREBASE_AUTH);
    const { connectAuthEmulator, setPersistence } = await import('firebase/auth');
    expect(connectAuthEmulator).toHaveBeenCalledWith(auth, 'http://127.0.0.1:9180', {
      disableWarnings: true,
    });
    expect(vi.mocked(connectAuthEmulator).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(setPersistence).mock.invocationCallOrder[0] as number,
    );
  });

  it('points Firestore, Storage and Functions at their emulators', async () => {
    const db = TestBed.inject(FIRESTORE_DB);
    const storage = TestBed.inject(FIREBASE_STORAGE);
    const functions = TestBed.inject(FIREBASE_FUNCTIONS);

    const { connectFirestoreEmulator } = await import('firebase/firestore');
    const { connectStorageEmulator } = await import('firebase/storage');
    const { connectFunctionsEmulator } = await import('firebase/functions');
    expect(connectFirestoreEmulator).toHaveBeenCalledWith(db, '127.0.0.1', 8180);
    expect(connectStorageEmulator).toHaveBeenCalledWith(storage, '127.0.0.1', 9181);
    expect(connectFunctionsEmulator).toHaveBeenCalledWith(functions, '127.0.0.1', 5181);
  });
});
