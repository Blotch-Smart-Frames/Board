import { TestBed } from '@angular/core/testing';
import { getDoc, setDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import type { User as FirebaseUser } from 'firebase/auth';
import { FIREBASE_FUNCTIONS, FIRESTORE_DB } from '../firebase/firebase.config';
import { UserService } from './user.service';

vi.mock('firebase/firestore', () => ({
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  serverTimestamp: vi.fn(() => 'SERVER_TIMESTAMP'),
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(),
}));

describe('UserService', () => {
  let service: UserService;

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [
        { provide: FIRESTORE_DB, useValue: {} },
        { provide: FIREBASE_FUNCTIONS, useValue: { __fake: 'functions' } },
      ],
    });
    service = TestBed.inject(UserService);
  });

  describe('syncUserProfile', () => {
    it('lower-cases the email and defaults missing fields, merging into the doc', async () => {
      vi.mocked(setDoc).mockResolvedValue(undefined);

      await service.syncUserProfile({
        uid: 'u1',
        email: 'Jane@Example.com',
        displayName: null,
        photoURL: null,
      } as FirebaseUser);

      expect(setDoc).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ email: 'jane@example.com', displayName: '', photoURL: null }),
        { merge: true },
      );
    });

    it('swallows errors instead of throwing', async () => {
      vi.mocked(setDoc).mockRejectedValue(new Error('offline'));

      await expect(
        service.syncUserProfile({ uid: 'u1', email: 'a@b.com' } as FirebaseUser),
      ).resolves.toBeUndefined();
    });

    it('falls back to an empty email string when the FirebaseUser has none', async () => {
      await service.syncUserProfile({
        uid: 'u1',
        email: null,
        displayName: 'Jane',
        photoURL: null,
      } as unknown as FirebaseUser);

      expect(setDoc).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ email: '' }),
        { merge: true },
      );
    });
  });

  describe('findUserIdByEmail', () => {
    it('asks the findUserByEmail callable, which alone can search profiles', async () => {
      const call = vi.fn().mockResolvedValue({ data: { id: 'u1' } });
      vi.mocked(httpsCallable).mockReturnValue(call as never);

      expect(await service.findUserIdByEmail('A@B.com')).toBe('u1');

      expect(httpsCallable).toHaveBeenCalledWith({ __fake: 'functions' }, 'findUserByEmail');
      expect(call).toHaveBeenCalledWith({ email: 'A@B.com' });
    });

    it('returns null when no one has signed in with the address', async () => {
      vi.mocked(httpsCallable).mockReturnValue(vi.fn().mockResolvedValue({ data: null }) as never);

      expect(await service.findUserIdByEmail('nobody@example.com')).toBeNull();
    });

    it("passes on the callable's refusal, such as too many lookups", async () => {
      const refused = new Error('Too many lookups. Wait a few minutes and try again.');
      vi.mocked(httpsCallable).mockReturnValue(vi.fn().mockRejectedValue(refused) as never);

      await expect(service.findUserIdByEmail('a@b.com')).rejects.toBe(refused);
    });
  });

  describe('getUserById', () => {
    it('returns null for a missing doc', async () => {
      vi.mocked(getDoc).mockResolvedValue({ exists: () => false } as never);

      expect(await service.getUserById('missing')).toBeNull();
    });
  });

  describe('getUsersByIds', () => {
    it('short-circuits on an empty array', async () => {
      expect(await service.getUsersByIds([])).toEqual([]);
      expect(getDoc).not.toHaveBeenCalled();
    });

    it('filters out ids that resolve to no user', async () => {
      vi.mocked(getDoc)
        .mockResolvedValueOnce({
          exists: () => true,
          id: 'u1',
          data: () => ({ email: 'a@b.com' }),
        } as never)
        .mockResolvedValueOnce({ exists: () => false } as never);

      expect(await service.getUsersByIds(['u1', 'missing'])).toEqual([
        { id: 'u1', email: 'a@b.com' },
      ]);
    });
  });
});
