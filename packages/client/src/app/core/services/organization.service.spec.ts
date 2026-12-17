import { TestBed } from '@angular/core/testing';
import {
  collectionGroup,
  deleteDoc,
  getDocs,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { FIRESTORE_DB } from '../firebase/firebase.config';
import { OrganizationService } from './organization.service';

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  collectionGroup: vi.fn((_db: unknown, id: string) => ({ group: id })),
  doc: vi.fn((parent: { path?: string }, ...segments: string[]) =>
    segments.length
      ? { path: segments.join('/') }
      : { path: `${parent.path}/auto-id`, id: 'auto-id' },
  ),
  query: vi.fn((ref: unknown, ...constraints: unknown[]) => ({ ref, constraints })),
  where: vi.fn((field: string, op: string, value: unknown) => ({ field, op, value })),
  getDocs: vi.fn(),
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
  serverTimestamp: vi.fn(() => 'NOW'),
  writeBatch: vi.fn(),
}));

function fakeBatch() {
  const batch = {
    set: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    commit: vi.fn().mockResolvedValue(undefined),
  };
  vi.mocked(writeBatch).mockReturnValue(batch as never);
  return batch;
}

/** A document found by a collection group query, under `parentId`, or at the root with none. */
function found(id: string, parentId: string | null, data: Record<string, unknown> = {}) {
  return {
    id,
    ref: { parent: { parent: parentId === null ? null : { id: parentId } } },
    data: () => data,
  };
}

describe('OrganizationService', () => {
  let service: OrganizationService;

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({ providers: [{ provide: FIRESTORE_DB, useValue: {} }] });
    service = TestBed.inject(OrganizationService);
  });

  it('makes an organization with its owner in one batch, at an id it makes up', async () => {
    const batch = fakeBatch();

    const id = await service.createOrganization({ name: 'Acme', color: '#6366f1' }, 'u1');

    expect(id).toBe('auto-id');
    expect(batch.set).toHaveBeenCalledWith(
      { path: 'organizations/auto-id' },
      { name: 'Acme', color: '#6366f1', ownerId: 'u1', createdAt: 'NOW', updatedAt: 'NOW' },
    );
    expect(batch.set).toHaveBeenCalledWith(
      { path: 'organizations/auto-id/members/u1' },
      { uid: 'u1', role: 'owner', addedBy: null, joinedAt: 'NOW' },
    );
    expect(batch.commit).toHaveBeenCalled();
  });

  it('makes one at the id given', async () => {
    const batch = fakeBatch();

    expect(await service.createOrganization({ name: 'Mine', color: '#000000' }, 'u1', 'u1')).toBe(
      'u1',
    );
    expect(batch.set).toHaveBeenCalledWith({ path: 'organizations/u1' }, expect.anything());
  });

  it('updates an organization', async () => {
    await service.updateOrganization('o1', { name: 'Acme Inc' });
    expect(updateDoc).toHaveBeenCalledWith(
      { path: 'organizations/o1' },
      { name: 'Acme Inc', updatedAt: 'NOW' },
    );
  });

  it('deletes an organization and retires its id in one batch', async () => {
    const batch = fakeBatch();

    await service.deleteOrganization('o1');

    expect(batch.delete).toHaveBeenCalledWith({ path: 'organizations/o1' });
    expect(batch.set).toHaveBeenCalledWith(
      { path: 'deletedOrganizations/o1' },
      { deletedAt: 'NOW' },
    );
    expect(batch.commit).toHaveBeenCalled();
  });

  it("finds the organizations a person belongs to, skipping any that aren't under one", async () => {
    vi.mocked(getDocs).mockResolvedValue({
      docs: [found('u1', 'o1'), found('u1', null), found('u1', 'o2')],
    } as never);

    expect(await service.membershipIds('u1')).toEqual(['o1', 'o2']);
    expect(collectionGroup).toHaveBeenCalledWith(expect.anything(), 'members');
    expect(where).toHaveBeenCalledWith('uid', '==', 'u1');
  });

  it('adds a member, changes their role and removes them', async () => {
    await service.addMember('o1', 'u2', 'member', 'u1');
    expect(setDoc).toHaveBeenCalledWith(
      { path: 'organizations/o1/members/u2' },
      { uid: 'u2', role: 'member', addedBy: 'u1', joinedAt: 'NOW' },
    );

    await service.setRole('o1', 'u2', 'admin');
    expect(updateDoc).toHaveBeenCalledWith(
      { path: 'organizations/o1/members/u2' },
      { role: 'admin' },
    );

    await service.removeMember('o1', 'u2');
    expect(deleteDoc).toHaveBeenCalledWith({ path: 'organizations/o1/members/u2' });
  });

  it('hands the organization on, keeping the old owner as an admin, in one batch', async () => {
    const batch = fakeBatch();

    await service.handOver('o1', 'u1', 'u2');

    expect(batch.update).toHaveBeenCalledWith(
      { path: 'organizations/o1' },
      { ownerId: 'u2', updatedAt: 'NOW' },
    );
    expect(batch.update).toHaveBeenCalledWith(
      { path: 'organizations/o1/members/u2' },
      { role: 'owner' },
    );
    expect(batch.update).toHaveBeenCalledWith(
      { path: 'organizations/o1/members/u1' },
      { role: 'admin' },
    );
    expect(batch.commit).toHaveBeenCalled();
  });

  it('invites an address in lower case, and withdraws the invitation', async () => {
    await service.invite('o1', ' Ada@Example.com ', 'member', 'u1');
    expect(setDoc).toHaveBeenCalledWith(
      { path: 'organizations/o1/invites/ada@example.com' },
      { email: 'ada@example.com', role: 'member', invitedBy: 'u1', createdAt: 'NOW' },
    );

    await service.deleteInvite('o1', 'ada@example.com');
    expect(deleteDoc).toHaveBeenCalledWith({ path: 'organizations/o1/invites/ada@example.com' });
  });

  it("finds the invitations to a person's address, and the organization of each", async () => {
    vi.mocked(getDocs).mockResolvedValue({
      docs: [
        found('ada@example.com', 'o1', { email: 'ada@example.com', role: 'member' }),
        found('ada@example.com', null),
      ],
    } as never);

    expect(await service.invitesFor('Ada@Example.com')).toEqual([
      {
        orgId: 'o1',
        invite: { id: 'ada@example.com', email: 'ada@example.com', role: 'member' },
      },
    ]);
    expect(collectionGroup).toHaveBeenCalledWith(expect.anything(), 'invites');
    expect(where).toHaveBeenCalledWith('email', '==', 'ada@example.com');
  });

  it('takes up an invitation with its role, removing it in the same batch', async () => {
    const batch = fakeBatch();
    const invite = {
      id: 'ada@example.com',
      email: 'ada@example.com',
      role: 'roomManager',
      invitedBy: 'u1',
      createdAt: {} as never,
    };

    await service.acceptInvite('o1', invite, 'u2');

    expect(batch.set).toHaveBeenCalledWith(
      { path: 'organizations/o1/members/u2' },
      { uid: 'u2', role: 'roomManager', addedBy: 'u1', joinedAt: 'NOW' },
    );
    expect(batch.delete).toHaveBeenCalledWith({
      path: 'organizations/o1/invites/ada@example.com',
    });
    expect(batch.commit).toHaveBeenCalled();
  });

  it('makes a custom role at a fresh id, and changes it', async () => {
    const roleId = await service.createRole('o1', { name: 'Guests', permissions: ['rooms.book'] });

    expect(roleId).toMatch(/^r-[a-z0-9]{10}$/);
    expect(setDoc).toHaveBeenCalledWith(
      { path: `organizations/o1/roles/${roleId}` },
      { name: 'Guests', permissions: ['rooms.book'], createdAt: 'NOW', updatedAt: 'NOW' },
    );

    await service.updateRole('o1', roleId, { name: 'Visitors', permissions: [] });
    expect(updateDoc).toHaveBeenCalledWith(
      { path: `organizations/o1/roles/${roleId}` },
      { name: 'Visitors', permissions: [], updatedAt: 'NOW' },
    );
  });

  it('deletes a custom role, making its holders members in the same batch', async () => {
    const batch = fakeBatch();

    await service.deleteRole('o1', 'r-guests', ['u2', 'u3']);

    expect(batch.update).toHaveBeenCalledWith(
      { path: 'organizations/o1/members/u2' },
      { role: 'member' },
    );
    expect(batch.update).toHaveBeenCalledWith(
      { path: 'organizations/o1/members/u3' },
      { role: 'member' },
    );
    expect(batch.delete).toHaveBeenCalledWith({ path: 'organizations/o1/roles/r-guests' });
    expect(batch.commit).toHaveBeenCalled();
  });
});
