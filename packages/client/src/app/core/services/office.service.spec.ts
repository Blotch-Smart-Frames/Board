import { TestBed } from '@angular/core/testing';
import {
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  FieldPath,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { FIRESTORE_DB } from '../firebase/firebase.config';
import { OfficeService } from './office.service';

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments.join('/') })),
  addDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
  serverTimestamp: vi.fn(() => 'NOW'),
  arrayUnion: vi.fn((value: string) => ({ union: value })),
  arrayRemove: vi.fn((...values: string[]) => ({ remove: values.join(',') })),
  writeBatch: vi.fn(),
  deleteField: vi.fn(() => 'DELETE'),
  FieldPath: vi.fn(function (this: { path: string }, ...segments: string[]) {
    this.path = segments.join('/');
  }),
}));

describe('OfficeService', () => {
  let service: OfficeService;

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({ providers: [{ provide: FIRESTORE_DB, useValue: {} }] });
    service = TestBed.inject(OfficeService);
  });

  it('creates an office with the creator as its only member', async () => {
    vi.mocked(addDoc).mockResolvedValue({ id: 'office-1' } as never);

    const id = await service.createOffice({ name: 'HQ', timeZone: 'Europe/London' }, 'u1');

    expect(id).toBe('office-1');
    expect(collection).toHaveBeenCalledWith(expect.anything(), 'offices');
    expect(addDoc).toHaveBeenCalledWith(
      { path: 'offices' },
      {
        name: 'HQ',
        timeZone: 'Europe/London',
        ownerId: 'u1',
        memberIds: ['u1'],
        adminIds: [],
        createdAt: 'NOW',
        updatedAt: 'NOW',
      },
    );
  });

  it('updates an office', async () => {
    await service.updateOffice('office-1', { name: 'Head office' });
    expect(updateDoc).toHaveBeenCalledWith(
      { path: 'offices/office-1' },
      { name: 'Head office', updatedAt: 'NOW' },
    );
  });

  it('deletes an office and retires its id in one batch', async () => {
    const batch = { delete: vi.fn(), set: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(writeBatch).mockReturnValue(batch as never);

    await service.deleteOffice('office-1');

    expect(batch.delete).toHaveBeenCalledWith({ path: 'offices/office-1' });
    expect(batch.set).toHaveBeenCalledWith(
      { path: 'deletedOffices/office-1' },
      { deletedAt: 'NOW' },
    );
    expect(batch.commit).toHaveBeenCalled();
    expect(deleteDoc).not.toHaveBeenCalled();
  });

  it('adds a member', async () => {
    await service.addMember('office-1', 'u2');

    expect(arrayUnion).toHaveBeenCalledWith('u2');
    expect(updateDoc).toHaveBeenCalledWith(
      { path: 'offices/office-1' },
      { memberIds: { union: 'u2' }, updatedAt: 'NOW' },
    );
  });

  it('removes a member along with any role they had', async () => {
    await service.removeMember('office-1', 'u2');

    expect(updateDoc).toHaveBeenCalledWith(
      { path: 'offices/office-1' },
      {
        memberIds: { remove: 'u2' },
        adminIds: { remove: 'u2' },
        roomManagerIds: { remove: 'u2' },
        updatedAt: 'NOW',
      },
    );
  });

  it('gives a member one role at a time', async () => {
    await service.setRole('office-1', 'u2', 'admin');
    await service.setRole('office-1', 'u2', 'roomManager');
    await service.setRole('office-1', 'u2', 'member');

    const office = { path: 'offices/office-1' };
    expect(updateDoc).toHaveBeenNthCalledWith(1, office, {
      adminIds: { union: 'u2' },
      roomManagerIds: { remove: 'u2' },
      updatedAt: 'NOW',
    });
    expect(updateDoc).toHaveBeenNthCalledWith(2, office, {
      adminIds: { remove: 'u2' },
      roomManagerIds: { union: 'u2' },
      updatedAt: 'NOW',
    });
    expect(updateDoc).toHaveBeenNthCalledWith(3, office, {
      adminIds: { remove: 'u2' },
      roomManagerIds: { remove: 'u2' },
      updatedAt: 'NOW',
    });
  });

  it("saves the office's facilities, taking removed ones off rooms in the same batch", async () => {
    const batch = { update: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(writeBatch).mockReturnValue(batch as never);

    await service.updateFacilities(
      'office-1',
      { set: { 'f-a': 'Zoom Room' }, removed: ['f-b', 'f-c'] },
      ['r1'],
    );

    expect(batch.update).toHaveBeenCalledTimes(2);
    // Only the facilities edited, by path, so others on the office stay.
    expect(batch.update).toHaveBeenCalledWith(
      { path: 'offices/office-1' },
      'updatedAt',
      'NOW',
      expect.objectContaining({ path: 'facilities/f-a' }),
      'Zoom Room',
      expect.objectContaining({ path: 'facilities/f-b' }),
      'DELETE',
      expect.objectContaining({ path: 'facilities/f-c' }),
      'DELETE',
    );
    expect(FieldPath).toHaveBeenCalledWith('facilities', 'f-a');
    expect(batch.update).toHaveBeenCalledWith(
      { path: 'offices/office-1/rooms/r1' },
      { customFacilities: { remove: 'f-b,f-c' }, updatedAt: 'NOW' },
    );
    expect(arrayRemove).toHaveBeenCalledWith('f-b', 'f-c');
    expect(batch.commit).toHaveBeenCalled();
  });

  it('creates a room with its door settings', async () => {
    vi.mocked(addDoc).mockResolvedValue({ id: 'room-1' } as never);

    const id = await service.createRoom(
      'office-1',
      {
        name: 'Boardroom',
        capacity: 8,
        floor: null,
        amenities: ['display'],
        customFacilities: [],
        privacy: 'organizer',
        checkIn: { required: false, releaseAfterMinutes: 10, opensMinutesBefore: 5 },
        walkUp: { enabled: true, anonymous: false, maxMinutes: 60 },
      },
      'a0',
    );

    expect(id).toBe('room-1');
    expect(addDoc).toHaveBeenCalledWith(
      { path: 'offices/office-1/rooms' },
      {
        name: 'Boardroom',
        capacity: 8,
        floor: null,
        amenities: ['display'],
        customFacilities: [],
        privacy: 'organizer',
        checkIn: { required: false, releaseAfterMinutes: 10, opensMinutesBefore: 5 },
        walkUp: { enabled: true, anonymous: false, maxMinutes: 60 },
        order: 'a0',
        createdAt: 'NOW',
        updatedAt: 'NOW',
      },
    );
  });

  it('updates and deletes a room', async () => {
    await service.updateRoom('office-1', 'room-1', { capacity: 4 });
    await service.deleteRoom('office-1', 'room-1');

    expect(doc).toHaveBeenCalledWith(expect.anything(), 'offices', 'office-1', 'rooms', 'room-1');
    expect(updateDoc).toHaveBeenCalledWith(
      { path: 'offices/office-1/rooms/room-1' },
      { capacity: 4, updatedAt: 'NOW' },
    );
    expect(deleteDoc).toHaveBeenCalledWith({ path: 'offices/office-1/rooms/room-1' });
  });
});
