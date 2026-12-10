import { Service, computed, inject } from '@angular/core';
import { collection, query, where, type Query } from 'firebase/firestore';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import { AuthStore } from '../../../core/auth/auth.store';
import { OfficeService } from '../../../core/services/office.service';
import { collectionSignal } from '../../../core/interop/signal-interop';
import type { CreateOfficeInput, Office } from '../../../shared/types/board';

/** The offices the signed-in user belongs to, sorted by name. */
@Service()
export class OfficesStore {
  private readonly db = inject(FIRESTORE_DB);
  private readonly authStore = inject(AuthStore);
  private readonly officeService = inject(OfficeService);

  private readonly currentUserId = computed(() => this.authStore.user()?.uid ?? null);

  // No orderBy: an array-contains query sorted on another field needs a
  // composite index, and a person belongs to few enough offices to sort here.
  private readonly officesQuery = computed<Query | null>(() => {
    const userId = this.currentUserId();
    return userId
      ? query(collection(this.db, 'offices'), where('memberIds', 'array-contains', userId))
      : null;
  });

  private readonly unsortedOffices = collectionSignal<Office>(() => this.officesQuery());

  readonly isLoading = computed(
    () => !!this.currentUserId() && this.unsortedOffices() === undefined,
  );

  readonly offices = computed(() =>
    [...(this.unsortedOffices() ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
  );

  /** Creates an office owned by the signed-in user and resolves with its id. */
  createOffice(input: CreateOfficeInput): Promise<string> {
    const userId = this.currentUserId();
    if (!userId) return Promise.reject(new Error('Not authenticated'));
    return this.officeService.createOffice(input, userId);
  }
}
