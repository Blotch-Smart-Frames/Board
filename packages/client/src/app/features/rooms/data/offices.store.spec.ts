import { TestBed } from '@angular/core/testing';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { FIRESTORE_DB } from '../../../core/firebase/firebase.config';
import { OrganizationStore } from '../../../core/organization/organization.store';
import { OfficeService } from '../../../core/services/office.service';
import { fakeOrganizationStore } from '../../../../testing/fake-organization-store';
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
  let organizationStore: ReturnType<typeof fakeOrganizationStore>;
  let onNext: SnapshotCallback | undefined;
  let officeService: { createOffice: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    onNext = undefined;
    organizationStore = fakeOrganizationStore();
    officeService = { createOffice: vi.fn().mockResolvedValue('office-1') };
    vi.mocked(onSnapshot).mockImplementation((_ref: unknown, next: unknown) => {
      onNext = next as SnapshotCallback;
      return vi.fn();
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: FIRESTORE_DB, useValue: {} },
        { provide: OrganizationStore, useValue: organizationStore },
        { provide: OfficeService, useValue: officeService },
      ],
    });
  });

  it("lists the organization's offices, sorted by name", () => {
    const store = TestBed.inject(OfficesStore);
    expect(store.isLoading()).toBe(true);
    expect(store.offices()).toEqual([]);
    TestBed.flushEffects();

    expect(collection).toHaveBeenCalledWith({}, 'offices');
    expect(where).toHaveBeenCalledWith('orgId', '==', 'acme');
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

  it("loads until the person's organizations have", () => {
    organizationStore.organizations.set(undefined);
    organizationStore.currentOrg.set(null);
    const store = TestBed.inject(OfficesStore);
    TestBed.flushEffects();

    expect(store.isLoading()).toBe(true);
    expect(onSnapshot).not.toHaveBeenCalled();
  });

  it('has no offices and is not loading without an organization', () => {
    organizationStore.organizations.set([]);
    organizationStore.currentOrg.set(null);
    const store = TestBed.inject(OfficesStore);
    TestBed.flushEffects();

    expect(store.isLoading()).toBe(false);
    expect(store.offices()).toEqual([]);
    expect(onSnapshot).not.toHaveBeenCalled();
  });

  it('lets roles that manage offices create one in the organization', async () => {
    const store = TestBed.inject(OfficesStore);
    expect(store.canCreate()).toBe(true);

    await expect(store.createOffice({ name: 'HQ', timeZone: 'UTC' })).resolves.toBe('office-1');
    expect(officeService.createOffice).toHaveBeenCalledWith(
      { name: 'HQ', timeZone: 'UTC' },
      'acme',
    );

    organizationStore.role.set('member');
    expect(store.canCreate()).toBe(false);
  });

  it('refuses to create an office without an organization', async () => {
    organizationStore.currentOrg.set(null);
    const store = TestBed.inject(OfficesStore);

    await expect(store.createOffice({ name: 'HQ', timeZone: 'UTC' })).rejects.toThrow(
      'No organization selected',
    );
  });
});
