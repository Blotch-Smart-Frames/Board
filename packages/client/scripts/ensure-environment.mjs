// The e2e build swaps environment.ts for environment.e2e.ts, but Angular still
// wants the file it replaces to exist. environment.ts is git-ignored and holds
// the real project's config, so a checkout without one (such as CI's e2e job)
// gets a copy of the example, whose empty values the e2e build never reads.
// An environment.ts already in place is left alone.
import { copyFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const environment = fileURLToPath(new URL('../src/environments/environment.ts', import.meta.url));
const example = fileURLToPath(
  new URL('../src/environments/environment.example.ts', import.meta.url),
);

if (!existsSync(environment)) copyFileSync(example, environment);
