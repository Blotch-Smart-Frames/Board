import { Service, inject } from '@angular/core';
import { httpsCallable } from 'firebase/functions';
import { FIREBASE_FUNCTIONS } from '../firebase/firebase.config';
import type {
  CreateDisplayKeyResult,
  DoorLinkResult,
  RoomsAdminRequest,
} from '../../shared/types/board';

type RoomRef = { officeId: string; roomId: string };

/**
 * Room settings only the functions can change, through the `roomsAdmin`
 * callable: door display keys, and the links behind a room's QR code.
 */
@Service()
export class RoomsAdminService {
  private readonly functions = inject(FIREBASE_FUNCTIONS);

  private async call<T>(request: RoomsAdminRequest): Promise<T> {
    const call = httpsCallable<RoomsAdminRequest, T>(this.functions, 'roomsAdmin');
    return (await call(request)).data;
  }

  /** Creates a display key. The key is in the result, and only there. */
  createDisplayKey(room: RoomRef, label: string): Promise<CreateDisplayKeyResult> {
    return this.call({ action: 'createDisplayKey', ...room, label });
  }

  async revokeDisplayKey(room: RoomRef, keyId: string): Promise<void> {
    await this.call({ action: 'revokeDisplayKey', ...room, keyId });
  }

  /** The room's QR code link, which keeps working until the links are replaced. */
  async getDoorLink(room: RoomRef): Promise<string> {
    return (await this.call<DoorLinkResult>({ action: 'getDoorLink', ...room })).url;
  }

  /** Retires the room's QR codes and links, returning the new link. */
  async rotateDoorLinks(room: RoomRef): Promise<string> {
    return (await this.call<DoorLinkResult>({ action: 'rotateDoorLinks', ...room })).url;
  }
}
