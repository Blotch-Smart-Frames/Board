import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    // Every spec file talks to the same emulator database, so run them one at a time.
    fileParallelism: false,
    testTimeout: 15_000,
  },
});
