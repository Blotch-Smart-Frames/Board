# packages/e2e

- `npx playwright test <spec>` starts the docker stack if it is not up. The emulator image copies the
  functions build and the rules, and the Hosting emulator serves `packages/client/dist/board-e2e`
  from the checkout that started it, so rerun `npm run stack:build` after changing either, or it
  tests stale code. Only the client's `build:e2e` (part of `stack:build`) builds the app against
  the emulators.
- Typecheck with `npx tsc --noEmit -p tsconfig.json`; there is no unit-test or coverage gate here.
- Several `playwright test` runs at once each need their own `--output` directory: Playwright empties
  it at the start of a run.
- Board signs in with Google only. `signInWithGoogle` (fixtures) clicks the app's button and picks
  the account in the Auth emulator's popup; `createTestUser` makes a Google account and the
  `users/{uid}` profile that sharing and invitations look people up by.
- Browsers are kept off the internet by `guardEgress` (on `context`, and in `pageAs`): the stack and
  `apis.google.com` (the popup cannot open without it) go through, the app's and the popup's
  stylesheets and fonts get empty fakes, Google's APIs get a 401, and anything else is aborted and
  noted as a `refused request` annotation. Stub with `page.route`, or allow a host with
  `test.use({ externalHosts })`.
- For a second person use the `teammate` and `intruder` fixtures, and `pageAs` for two browsers at
  once. `createTestUser` only for a test that needs a person no fixture is.
- Workers run at once against one stack, each with accounts of its own: read whole and delete only
  what the test's own accounts own (the fixtures clear their boards and offices; `leftovers` for
  the rest), never a whole collection.
- Seed through the `tests/emulator` helpers, in the shapes the app writes. Bookings, display keys and
  door links come only from the functions: make them with `bookRoom`, `roomsBooking`,
  `createDisplayKey` and `roomsAdmin`, never by writing the documents.
- Check rules as a user (`firestoreAs`, `callFunction`) and pair each denial with the owner
  succeeding at the same call.
- A test proving a suspected bug asserts the intended behavior and calls `expectSuspectedBug` once
  the request has reached the code under test; never `test.fail` a whole test.
- Door displays: `newBlotchFrame` and `readDisplay` play the Board Room widget; `waitForPush` reads
  what Board pushed to the Blotch stand-in. The Cloud Tasks emulator runs a push as soon as it is
  queued and refuses a second for the same window, so `waitForNextPushWindow` before each change
  a test expects pushed, the first included (making a display key writes the room as well).
- Scheduled functions never run on their own: `runScheduledFunction` calls one as Cloud Scheduler
  does (publishing to its Pub/Sub topic does not work for v2 functions), and it acts on the whole
  emulator.
- Waits on a trigger use `TRIGGER_TIMEOUT`, on a push `PUSH_TIMEOUT`; a test that waits on several
  pushes in turn raises its own timeout.
- `getDialog` over `getByRole("dialog")` (select popovers claim the role too). Hold a hold-to-confirm
  button with `holdToConfirm`.
- Run the full suite on a freshly restarted stack (`stack:stop`, `stack:start`): the Functions
  emulator never frees a worker, and the workers several concurrent runs leave behind outgrow the
  container, which then kills the Firestore emulator (the container turns unhealthy, and every
  call fails with "socket hang up").
