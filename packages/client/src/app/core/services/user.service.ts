import { Service, inject } from '@angular/core';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import type { User as FirebaseUser } from 'firebase/auth';
import { FIREBASE_FUNCTIONS, FIRESTORE_DB } from '../firebase/firebase.config';
import type { FindUserByEmailInput, FindUserByEmailResult, User } from '../../shared/types/board';

@Service()
export class UserService {
  private readonly db = inject(FIRESTORE_DB);
  private readonly functions = inject(FIREBASE_FUNCTIONS);

  private userRef(userId: string) {
    return doc(this.db, 'users', userId);
  }

  async syncUserProfile(user: FirebaseUser): Promise<void> {
    try {
      await setDoc(
        this.userRef(user.uid),
        {
          email: (user.email ?? '').toLowerCase(),
          displayName: user.displayName ?? '',
          photoURL: user.photoURL ?? null,
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
    } catch (error) {
      console.error('Failed to sync user profile:', error);
    }
  }

  /**
   * The id of the Board user who signed in with `email`, or null when no one has. The
   * `findUserByEmail` callable looks it up, since the rules let no client search profiles, which
   * would hand out everyone's address.
   */
  async findUserIdByEmail(email: string): Promise<string | null> {
    const call = httpsCallable<FindUserByEmailInput, FindUserByEmailResult>(
      this.functions,
      'findUserByEmail',
    );
    const result = await call({ email });
    return result.data?.id ?? null;
  }

  async getUserById(userId: string): Promise<User | null> {
    const snapshot = await getDoc(this.userRef(userId));
    return snapshot.exists() ? ({ id: snapshot.id, ...snapshot.data() } as User) : null;
  }

  async getUsersByIds(userIds: string[]): Promise<User[]> {
    if (userIds.length === 0) return [];
    const users = await Promise.all(userIds.map((id) => this.getUserById(id)));
    return users.filter((user): user is User => user !== null);
  }
}
