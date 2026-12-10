import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import { AuthStore } from '../../../core/auth/auth.store';
import { OfficeService } from '../../../core/services/office.service';
import { OfficesStore } from './offices.store';

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  query: vi.fn((ref: unknown, ...constraints: unknown[]) => ({ ref, constraints })),
  where: vi.fn((field: string, op: string, value: unknown) => ({ field, op, value })),
  onSnapshot: vi.fn(),
}));

type SnapshotCallback = (snapshot: unknown) => void;

function snapshotOf(docs: { id: string; name: string }[]) {
  return { docs: docs.map(({ id, ...data }) => ({ id, data: () => data })) };
}

describe('OfficesStore', () => {
  let user: ReturnType<typeof signal<{ uid: string } | null>>;
  let onNext: SnapshotCallback | undefined;
  let officeService: { createOffice: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    onNext = undefined;
    user = signal({ uid: 'u1' });
    officeService = { createOffice: vi.fn().mockResolvedValue('office-1') };
    vi.mocked(onSnapshot).mockImplementation((_ref: unknown, next: unknown) => {
      onNext = next as SnapshotCallback;
      return vi.fn();
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: FIRESTORE_DB, useValue: {} },
        { provide: AuthStore, useValue: { user } },
        { provide: OfficeService, useValue: officeService },
      ],
    });
  });

  it('lists the offices the user belongs to, sorted by name', () => {
    const store = TestBed.inject(OfficesStore);
    expect(store.isLoading()).toBe(true);
    expect(store.offices()).toEqual([]);
    TestBed.flushEffects();

    expect(collection).toHaveBeenCalledWith({}, 'offices');
    expect(where).toHaveBeenCalledWith('memberIds', 'array-contains', 'u1');
    expect(query).toHaveBeenCalled();

    onNext!(
      snapshotOf([
        { id: 'b', name: 'Studio' },
        { id: 'a', name: 'HQ' },
      ]),
    );

    expect(store.isLoading()).toBe(false);
    expect(store.offices().map((office) => office.name)).toEqual(['HQ', 'Studio']);
  });

  it('has no offices and is not loading when signed out', () => {
    user.set(null);
    const store = TestBed.inject(OfficesStore);
    TestBed.flushEffects();

    expect(store.isLoading()).toBe(false);
    expect(store.offices()).toEqual([]);
    expect(onSnapshot).not.toHaveBeenCalled();
  });

  it('creates an office owned by the signed-in user', async () => {
    const store = TestBed.inject(OfficesStore);

    await expect(store.createOffice({ name: 'HQ', timeZone: 'UTC' })).resolves.toBe('office-1');
    expect(officeService.createOffice).toHaveBeenCalledWith({ name: 'HQ', timeZone: 'UTC' }, 'u1');
  });

  it('refuses to create an office when signed out', async () => {
    user.set(null);
    const store = TestBed.inject(OfficesStore);

    await expect(store.createOffice({ name: 'HQ', timeZone: 'UTC' })).rejects.toThrow(
      'Not authenticated',
    );
  });
});
