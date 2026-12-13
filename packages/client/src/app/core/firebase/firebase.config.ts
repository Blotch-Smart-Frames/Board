import { InjectionToken, inject } from '@angular/core';
import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  browserLocalPersistence,
  setPersistence,
  type Auth,
} from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';
import { getFunctions, type Functions } from 'firebase/functions';
import { getStorage, type FirebaseStorage } from 'firebase/storage';
import { environment } from '../../../environments/environment';
import { GOOGLE_CONFIG } from '../config/google.config';

// Injection tokens (rather than plain module-level consts) so tests can
// override each Firebase SDK handle via TestBed instead of module-mocking —
// the Angular unit-test system doesn't support vi.mock for relative imports.

export const FIREBASE_APP = new InjectionToken<FirebaseApp>('FIREBASE_APP', {
  providedIn: 'root',
  factory: () =>
    initializeApp({
      apiKey: environment.firebase.apiKey,
      authDomain: environment.firebase.authDomain,
      projectId: environment.firebase.projectId,
      storageBucket: environment.firebase.storageBucket,
      messagingSenderId: environment.firebase.messagingSenderId,
      appId: environment.firebase.appId,
    }),
});

export const FIREBASE_AUTH = new InjectionToken<Auth>('FIREBASE_AUTH', {
  providedIn: 'root',
  factory: () => {
    const auth = getAuth(inject(FIREBASE_APP));
    setPersistence(auth, browserLocalPersistence);
    return auth;
  },
});

export const FIRESTORE_DB = new InjectionToken<Firestore>('FIRESTORE_DB', {
  providedIn: 'root',
  factory: () => getFirestore(inject(FIREBASE_APP)),
});

export const FIREBASE_STORAGE = new InjectionToken<FirebaseStorage>('FIREBASE_STORAGE', {
  providedIn: 'root',
  factory: () => getStorage(inject(FIREBASE_APP)),
});

// Callable Cloud Functions are pinned to us-central1 to match the region the
// server-side callables (see packages/functions/src/callable) deploy to.
export const FIREBASE_FUNCTIONS = new InjectionToken<Functions>('FIREBASE_FUNCTIONS', {
  providedIn: 'root',
  factory: () => getFunctions(inject(FIREBASE_APP), 'us-central1'),
});

// Sign-in asks only for Google's default openid, email and profile scopes.
// They aren't sensitive, so signing in shows no "unverified app" warning and
// doesn't count toward Google's 100-user cap for unverified apps.
export const GOOGLE_AUTH_PROVIDER = new InjectionToken<GoogleAuthProvider>('GOOGLE_AUTH_PROVIDER', {
  providedIn: 'root',
  factory: () => new GoogleAuthProvider(),
});

// Calendar access is asked for on its own, when someone turns on a task's
// calendar sync (AuthService.requestCalendarAccess).
export const GOOGLE_CALENDAR_PROVIDER = new InjectionToken<GoogleAuthProvider>(
  'GOOGLE_CALENDAR_PROVIDER',
  {
    providedIn: 'root',
    factory: () => {
      const provider = new GoogleAuthProvider();
      for (const scope of GOOGLE_CONFIG.scopes) provider.addScope(scope);
      return provider;
    },
  },
);
