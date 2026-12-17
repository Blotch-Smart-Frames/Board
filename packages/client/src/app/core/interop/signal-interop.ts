import { computed, signal, type Signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { Observable, of, switchMap } from 'rxjs';
import {
  onSnapshot,
  type CollectionReference,
  type DocumentData,
  type DocumentReference,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { onAuthStateChanged, type Auth, type User } from 'firebase/auth';

/**
 * A live Firestore read as a signal: `undefined` until the first snapshot.
 *
 * When the listener fails (permission denied, a missing index, the network),
 * the value is `null` or `[]`, as it always has been, so callers that don't
 * look at `error` keep working. `error` holds what went wrong, so a failed
 * read can be told from one that found nothing, and `retry()` listens again.
 */
export type LiveSignal<T> = Signal<T | undefined> & {
  /** Why the listener stopped, or null while it's live or loading. */
  readonly error: Signal<unknown>;
  /** Listens again, from loading, after an error. */
  retry(): void;
};

/**
 * Bridges a reactive Firestore source into a LiveSignal. Re-subscribes via
 * switchMap whenever the source changes (e.g. a different boardId) or on
 * retry(), immediately clearing to `undefined` first so a new subscription
 * never briefly shows the previous source's data.
 */
function liveSignal<S, T>(
  sourceFn: () => S | null,
  none: T,
  listen: (source: S, next: (value: T) => void, fail: (error: unknown) => void) => () => void,
): LiveSignal<T> {
  const source = computed(sourceFn);
  const attempt = signal(0);
  const error = signal<unknown>(null);
  const value$ = toObservable(computed(() => ({ source: source(), attempt: attempt() }))).pipe(
    switchMap(({ source }) => {
      error.set(null);
      if (!source) return of(none);
      return new Observable<T | undefined>((subscriber) => {
        subscriber.next(undefined);
        return listen(
          source,
          (value) => subscriber.next(value),
          (err) => {
            console.error(err);
            error.set(err);
            subscriber.next(none);
          },
        );
      });
    }),
  );

  return Object.assign(toSignal(value$, { initialValue: undefined }), {
    error: error.asReadonly(),
    retry: () => attempt.update((n) => n + 1),
  });
}

/** Bridges a reactive Firestore document reference into a LiveSignal of its data. */
export function docSignal<T>(
  refFn: () => DocumentReference<DocumentData> | null,
): LiveSignal<T | null> {
  return liveSignal<DocumentReference<DocumentData>, T | null>(refFn, null, (ref, next, fail) =>
    onSnapshot(
      ref,
      (snapshot) => next(snapshot.exists() ? ({ id: snapshot.id, ...snapshot.data() } as T) : null),
      fail,
    ),
  );
}

/** A document as {@link collectionSignal} gives it by default: its id and its data. */
const withId = <T>(snapshot: QueryDocumentSnapshot<DocumentData>): T =>
  ({ id: snapshot.id, ...snapshot.data() }) as T;

/**
 * Bridges a reactive Firestore collection/query into a LiveSignal of its docs,
 * each as its id and data, or as `mapDoc` makes it (for a collection group
 * query that needs to know where each document is).
 */
export function collectionSignal<T>(
  queryFn: () => Query<DocumentData> | CollectionReference<DocumentData> | null,
  mapDoc: (snapshot: QueryDocumentSnapshot<DocumentData>) => T = withId,
): LiveSignal<T[]> {
  return liveSignal<Query<DocumentData> | CollectionReference<DocumentData>, T[]>(
    queryFn,
    [],
    (queryOrCollection, next, fail) =>
      onSnapshot(queryOrCollection, (snapshot) => next(snapshot.docs.map(mapDoc)), fail),
  );
}

/** Bridges Firebase Auth's callback-based state into a signal. `undefined` until the first callback fires. */
export function authStateSignal(auth: Auth): Signal<User | null | undefined> {
  const value$ = new Observable<User | null>((subscriber) =>
    onAuthStateChanged(auth, (user) => subscriber.next(user)),
  );

  return toSignal(value$, { initialValue: undefined });
}
