import { InjectionToken, isDevMode } from '@angular/core';

export type Features = {
  /** Meeting rooms: offices, rooms and bookings. */
  rooms: boolean;
};

/**
 * Switches for features that are still being built. They're on in `ng serve`
 * and tests, and off in production builds until they ship.
 */
export const FEATURES = new InjectionToken<Features>('FEATURES', {
  providedIn: 'root',
  factory: () => ({ rooms: isDevMode() }),
});
