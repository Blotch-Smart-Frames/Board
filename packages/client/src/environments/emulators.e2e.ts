import type { FirebaseEmulators } from './firebase-emulators';

// The emulators of the end-to-end stack (packages/e2e), published on the IPv4
// loopback. `localhost` would resolve to IPv6 first, where nothing listens.
export const emulators: FirebaseEmulators | null = {
  auth: { host: '127.0.0.1', port: 9180 },
  firestore: { host: '127.0.0.1', port: 8180 },
  storage: { host: '127.0.0.1', port: 9181 },
  functions: { host: '127.0.0.1', port: 5181 },
};
