/** Where one emulator listens, as the browser reaches it. */
export type EmulatorAddress = { host: string; port: number };

/**
 * The Firebase emulators a build talks to in place of the real project, as the
 * end-to-end stack publishes them. Builds made for the real project have none.
 */
export type FirebaseEmulators = {
  auth: EmulatorAddress;
  firestore: EmulatorAddress;
  storage: EmulatorAddress;
  functions: EmulatorAddress;
};
