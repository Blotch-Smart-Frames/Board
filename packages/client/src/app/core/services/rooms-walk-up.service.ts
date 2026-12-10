import { Service, inject } from '@angular/core';
import { httpsCallable } from 'firebase/functions';
import { FIREBASE_FUNCTIONS } from '../firebase/firebase.config';
import type {
  RoomsBookingResult,
  RoomsWalkUpRequest,
  WalkUpStatus,
} from '../../shared/types/board';

/** A room's door link: the room, and the token from its QR code. */
export type DoorLink = { officeId: string; roomId: string; token: string };

/**
 * The walk-up page's calls to the `roomsWalkUp` callable. They work without
 * signing in: the token from the room's QR code is the credential. When
 * someone is signed in, Firebase sends their ID token too.
 */
@Service()
export class RoomsWalkUpService {
  private readonly functions = inject(FIREBASE_FUNCTIONS);

  private async call<T>(request: RoomsWalkUpRequest): Promise<T> {
    const call = httpsCallable<RoomsWalkUpRequest, T>(this.functions, 'roomsWalkUp');
    return (await call(request)).data;
  }

  status(link: DoorLink): Promise<WalkUpStatus> {
    return this.call({ action: 'status', ...link });
  }

  async book(link: DoorLink, minutes: number, name?: string): Promise<string> {
    // Firebase sends a property set to undefined as null, which the callable refuses.
    const request: RoomsWalkUpRequest = {
      action: 'book',
      ...link,
      minutes,
      ...(name ? { name } : {}),
    };
    return (await this.call<RoomsBookingResult>(request)).bookingId;
  }

  async change(link: DoorLink, action: 'checkIn' | 'extend' | 'end', bookingId: string) {
    await this.call<RoomsBookingResult>({ action, ...link, bookingId });
  }
}
