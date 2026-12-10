import { Service, inject } from '@angular/core';
import {
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  doc,
  FieldPath,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { FIRESTORE_DB } from '../firebase/firebase.config';
import {
  type CreateOfficeInput,
  type OfficeFacilityChanges,
  type OfficeRole,
  type RoomSettingsInput,
  type UpdateOfficeInput,
  type UpdateRoomInput,
} from '../../shared/types/board';

/**
 * Firestore writes for offices and their rooms. What each person may change is
 * enforced by firestore.rules: admins manage members and the office, admins
 * and room managers set up rooms and the office's facilities, only the owner
 * chooses admins or deletes the office, and members can leave.
 */
@Service()
export class OfficeService {
  private readonly db = inject(FIRESTORE_DB);

  private officeRef(officeId: string) {
    return doc(this.db, 'offices', officeId);
  }

  private roomRef(officeId: string, roomId: string) {
    return doc(this.db, 'offices', officeId, 'rooms', roomId);
  }

  /** Creates an office owned by `userId` and resolves with its id. */
  async createOffice(input: CreateOfficeInput, userId: string): Promise<string> {
    const ref = await addDoc(collection(this.db, 'offices'), {
      name: input.name,
      timeZone: input.timeZone,
      ownerId: userId,
      memberIds: [userId],
      adminIds: [],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return ref.id;
  }

  async updateOffice(officeId: string, updates: UpdateOfficeInput): Promise<void> {
    await updateDoc(this.officeRef(officeId), { ...updates, updatedAt: serverTimestamp() });
  }

  /**
   * Deletes the office document; the cleanupDeletedOffice function removes its
   * rooms. A tombstone written in the same batch retires the office's id, so a
   * former member can't create a new office there and read the old rooms
   * before cleanup has removed them.
   */
  async deleteOffice(officeId: string): Promise<void> {
    const batch = writeBatch(this.db);
    batch.delete(this.officeRef(officeId));
    batch.set(doc(this.db, 'deletedOffices', officeId), { deletedAt: serverTimestamp() });
    await batch.commit();
  }

  async addMember(officeId: string, userId: string): Promise<void> {
    await updateDoc(this.officeRef(officeId), {
      memberIds: arrayUnion(userId),
      updatedAt: serverTimestamp(),
    });
  }

  /** Removes someone from the office, and any role they had. Also how a member leaves. */
  async removeMember(officeId: string, userId: string): Promise<void> {
    await updateDoc(this.officeRef(officeId), {
      memberIds: arrayRemove(userId),
      adminIds: arrayRemove(userId),
      roomManagerIds: arrayRemove(userId),
      updatedAt: serverTimestamp(),
    });
  }

  /**
   * Gives a member a role, taking away the one they had in the same write: the
   * rules hold that no one is both an admin and a room manager.
   */
  async setRole(
    officeId: string,
    userId: string,
    role: Exclude<OfficeRole, 'owner'>,
  ): Promise<void> {
    await updateDoc(this.officeRef(officeId), {
      adminIds: role === 'admin' ? arrayUnion(userId) : arrayRemove(userId),
      roomManagerIds: role === 'roomManager' ? arrayUnion(userId) : arrayRemove(userId),
      updatedAt: serverTimestamp(),
    });
  }

  /**
   * Adds, renames and removes the office's own facilities one by one, so
   * any the edit doesn't name, such as one another manager just added, stay.
   * Rooms that had one taken away (`roomIds`) drop it in the same batch, so
   * no room keeps a facility the office no longer has.
   */
  async updateFacilities(
    officeId: string,
    { set, removed }: OfficeFacilityChanges,
    roomIds: string[],
  ): Promise<void> {
    // Paths built from parts, so an id is never split at a dot.
    const edits = [
      ...Object.entries(set).flatMap(([id, label]) => [new FieldPath('facilities', id), label]),
      ...removed.flatMap((id) => [new FieldPath('facilities', id), deleteField()]),
    ];
    const batch = writeBatch(this.db);
    batch.update(this.officeRef(officeId), 'updatedAt', serverTimestamp(), ...edits);
    for (const roomId of roomIds) {
      batch.update(this.roomRef(officeId, roomId), {
        customFacilities: arrayRemove(...removed),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  }

  async createRoom(officeId: string, input: RoomSettingsInput, order: string): Promise<string> {
    const ref = await addDoc(collection(this.db, 'offices', officeId, 'rooms'), {
      ...input,
      order,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return ref.id;
  }

  async updateRoom(officeId: string, roomId: string, updates: UpdateRoomInput): Promise<void> {
    await updateDoc(this.roomRef(officeId, roomId), { ...updates, updatedAt: serverTimestamp() });
  }

  async deleteRoom(officeId: string, roomId: string): Promise<void> {
    await deleteDoc(this.roomRef(officeId, roomId));
  }
}
