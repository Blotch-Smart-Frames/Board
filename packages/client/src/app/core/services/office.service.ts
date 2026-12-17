import { Service, inject } from '@angular/core';
import {
  addDoc,
  arrayRemove,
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
  type RoomSettingsInput,
  type UpdateOfficeInput,
  type UpdateRoomInput,
} from '../../shared/types/board';

/**
 * Firestore writes for offices and their rooms. What each person may change is
 * enforced by firestore.rules, by their role in the office's organization:
 * roles that manage offices create, edit and delete them, and roles that
 * manage rooms set up rooms and the office's facilities.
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

  /** Creates an office run by the organization `orgId` and resolves with its id. */
  async createOffice(input: CreateOfficeInput, orgId: string): Promise<string> {
    const ref = await addDoc(collection(this.db, 'offices'), {
      name: input.name,
      timeZone: input.timeZone,
      orgId,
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
   * rooms. A tombstone written in the same batch retires the office's id, so
   * no one can create a new office there and read the old rooms before
   * cleanup has removed them.
   */
  async deleteOffice(officeId: string): Promise<void> {
    const batch = writeBatch(this.db);
    batch.delete(this.officeRef(officeId));
    batch.set(doc(this.db, 'deletedOffices', officeId), { deletedAt: serverTimestamp() });
    await batch.commit();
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
