import { Service, inject } from '@angular/core';
import {
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { FIRESTORE_DB } from '../firebase/firebase.config';
import {
  DEFAULT_ROOM_CHECK_IN,
  DEFAULT_ROOM_PRIVACY,
  DEFAULT_ROOM_WALK_UP,
  type CreateOfficeInput,
  type CreateRoomInput,
  type UpdateOfficeInput,
  type UpdateRoomInput,
} from '../../shared/types/board';

/**
 * Firestore writes for offices and their rooms. What each person may change is
 * enforced by firestore.rules: admins manage rooms and members, only the owner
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

  /** Removes someone from the office, admin role included. Also how a member leaves. */
  async removeMember(officeId: string, userId: string): Promise<void> {
    await updateDoc(this.officeRef(officeId), {
      memberIds: arrayRemove(userId),
      adminIds: arrayRemove(userId),
      updatedAt: serverTimestamp(),
    });
  }

  async setAdmin(officeId: string, userId: string, isAdmin: boolean): Promise<void> {
    await updateDoc(this.officeRef(officeId), {
      adminIds: isAdmin ? arrayUnion(userId) : arrayRemove(userId),
      updatedAt: serverTimestamp(),
    });
  }

  async createRoom(officeId: string, input: CreateRoomInput, order: string): Promise<string> {
    const ref = await addDoc(collection(this.db, 'offices', officeId, 'rooms'), {
      ...input,
      order,
      privacy: DEFAULT_ROOM_PRIVACY,
      checkIn: DEFAULT_ROOM_CHECK_IN,
      walkUp: DEFAULT_ROOM_WALK_UP,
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
