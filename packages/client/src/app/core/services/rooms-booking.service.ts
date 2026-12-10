import { Service, inject } from '@angular/core';
import { httpsCallable } from 'firebase/functions';
import { FIREBASE_FUNCTIONS } from '../firebase/firebase.config';
import type { RoomsBookingRequest, RoomsBookingResult } from '../../shared/types/board';

/**
 * Books and changes meeting-room bookings through the `roomsBooking`
 * callable. Bookings are never written from the browser: the server checks
 * for clashes in a transaction.
 */
@Service()
export class RoomsBookingService {
  private readonly functions = inject(FIREBASE_FUNCTIONS);

  async send(request: RoomsBookingRequest): Promise<string> {
    const call = httpsCallable<RoomsBookingRequest, RoomsBookingResult>(
      this.functions,
      'roomsBooking',
    );
    const result = await call(request);
    return result.data.bookingId;
  }
}

/**
 * The server's message for a room action it refused (a clash, a time in the
 * past, an expired door link…), which is written for people; a generic one
 * for anything else.
 */
export function bookingErrorMessage(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const message = (error as { message?: unknown } | null)?.message;
  const readable = [
    'functions/invalid-argument',
    'functions/failed-precondition',
    'functions/permission-denied',
    'functions/not-found',
    'functions/resource-exhausted',
  ];
  return typeof code === 'string' && readable.includes(code) && typeof message === 'string'
    ? message
    : 'Something went wrong. Please try again.';
}
