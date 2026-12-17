import { Service, computed, inject } from '@angular/core';
import { collection, query, where, type Query } from 'firebase/firestore';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import { OrganizationStore } from '../../../core/organization/organization.store';
import { OfficeService } from '../../../core/services/office.service';
import { collectionSignal } from '../../../core/interop/signal-interop';
import type { CreateOfficeInput, Office } from '../../../shared/types/board';

/** The offices of the organization being worked in, sorted by name. */
@Service()
export class OfficesStore {
  private readonly db = inject(FIRESTORE_DB);
  private readonly organizationStore = inject(OrganizationStore);
  private readonly officeService = inject(OfficeService);

  private readonly orgId = this.organizationStore.currentOrgId;

  // No orderBy: an equality query sorted on another field needs a composite
  // index, and an organization has few enough offices to sort here.
  private readonly officesQuery = computed<Query | null>(() => {
    const orgId = this.orgId();
    return orgId ? query(collection(this.db, 'offices'), where('orgId', '==', orgId)) : null;
  });

  private readonly unsortedOffices = collectionSignal<Office>(() => this.officesQuery());

  /** Until the person's organizations, then the current one's offices, have loaded. */
  readonly isLoading = computed(
    () =>
      this.organizationStore.organizations() === undefined ||
      (!!this.orgId() && this.unsortedOffices() === undefined),
  );

  readonly offices = computed(() =>
    [...(this.unsortedOffices() ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
  );

  /** Whether the person's role creates offices in the organization. */
  readonly canCreate = computed(() => this.organizationStore.permissions().has('offices.manage'));

  /** Creates an office in the organization being worked in and resolves with its id. */
  createOffice(input: CreateOfficeInput): Promise<string> {
    const orgId = this.orgId();
    if (!orgId) return Promise.reject(new Error('No organization selected'));
    return this.officeService.createOffice(input, orgId);
  }
}
