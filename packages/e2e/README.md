# E2E Tests

End-to-end tests for Board, written with [Playwright](https://playwright.dev/) and run in Chromium
and Firefox against a docker stack that stands in for production:

- the Firebase emulators for Auth, Firestore, Storage, the Cloud Functions, Cloud Tasks and
  Pub/Sub, with the Hosting emulator serving the web app's e2e build and handing `/api`, `/mcp` and
  `/oauth` to the functions, as production's Hosting does;
- a stand-in for Blotch's live push server, answering as `live.blotch.app` inside the stack, which
  records every push Board sends a door display;
- a stand-in for the metadata server a deployed function gets its credentials from, which the Admin
  SDK asks before it queues a Cloud Task.

## Running the suite

You need Docker and the repository's dependencies installed. Playwright's browsers are installed
with them.

```sh
npm run stack:build   # build the functions, the web app's e2e build and the images
npm run test:unix     # run the suite, starting the stack first if it is not already up
```

Build the stack again after changing anything it runs. The functions bundle and the Firestore and
Storage rules are copied into the emulator image, so a stale build tests stale code. The web app's
e2e build is mounted rather than copied, so `npm run build:e2e` in the client is enough after a
change to the app alone.

Starting the stack takes a while, so for repeated runs start it once and leave it up. The suite
reuses a stack it finds running:

```sh
npm run stack:start   # in one terminal
npm run test:unix     # in another, as often as needed
npm run stack:stop    # when done
```

The other scripts are `test:ui` for Playwright's UI mode, `test:debug` to step through a test,
`test:report` to open the last report, and `test:ci`, which is what CI runs.

Every test runs once in each browser, as a Playwright project named after it. Pass
`--project=chromium` or `--project=firefox` to run one browser only, which halves a long local run.

The emulators keep their state in memory, so restarting the stack empties them. The stack publishes
every port on the IPv4 loopback only, on ports of Board's own, and its compose project is named
`board-e2e`, so it runs beside Blotch's e2e stack and a Board dev server without either noticing.

## How the stack starts

Each service waits on the ones it needs, and each healthcheck waits for something a test depends on
rather than for a port to open:

- The Blotch stand-in makes a certificate for `live.blotch.app` when its image is built, and the
  emulator container fetches it before the emulators start and trusts it for that host. The
  functions then call a door display's widget hook URL unchanged, over HTTPS.
- The emulator container is healthy once the Functions emulator has loaded every function, every
  emulator answers and the Hosting emulator serves the app. It goes on checking for as long as it
  runs, so an emulator that dies turns it unhealthy.

## What the stack cannot do

- **Cloud Tasks runs a task as soon as it is queued.** Board gathers a room's changes into short
  windows and queues one push to its door displays per window, for Cloud Tasks to hold until the
  window has closed. The emulator holds nothing, and turns away a second task for a window it has
  already run, so the first change in a window is pushed at once and the rest of that window's
  changes are not pushed at all. Setting a frame up changes its room too. So a test waits for a
  fresh window with `waitForNextPushWindow` before each change it expects pushed, the first
  included.
- **Nothing runs on a schedule.** The scheduled functions run only when a test calls them with
  `runScheduledFunction`, which calls one as Cloud Scheduler does.
- **Google is not reachable.** The functions have no Google OAuth client, so an office cannot
  connect a Google account, and the browsers' calls to Google's APIs are refused the way an expired
  token is. Room calendar sync is not covered.
- **No text message is sent.** The functions hold stub Twilio credentials.

## Writing tests

The app suites drive the UI. The Blotch, MCP and security suites also call Firestore, Storage, the
Cloud Functions and the HTTP API directly, as a particular signed-in user, a door display or an AI
app, because the app only ever asks for what its user may have and so hides a hole in the rules
rather than exposing one.

### Fixtures

- `testUser` is the worker's own Google account, made once per worker. Asking for it also deletes
  the boards and offices it owns or belongs to, and its preferences, so every test starts it from
  nothing.
- `authenticatedPage` signs that account in through the app's own "Sign in with Google" button. The
  Auth emulator plays Google's sign-in popup, which lists its accounts to choose from.
- `teammate` and `intruder` are accounts for tests that need more than one person, made once per
  worker and cleared like `testUser` whenever a test asks for one.
- `pageAs` opens a browser of its own for a given account and signs it in, for a test that drives
  two people at once, such as a board's owner and a collaborator watching it change.
- `leftovers` takes the paths of documents a test wrote that the accounts' clean-up does not reach,
  and deletes each with everything beneath it once the test ends, pass or fail.
- Every browser the fixtures open, `pageAs` included, is kept off the internet by `guardEgress`. The
  stack's hosts go through, and so does Google's script loader, which the Firebase Auth SDK cannot
  open a sign-in popup without; its files are fetched once per worker. The stylesheets and fonts the
  app and the sign-in popup load from outside get empty fakes, Google's APIs get the refusal an
  expired token gets, and anything else is refused and noted on the test's report as a refused
  request. A test stubs a host with `page.route`, which Playwright tries before the guard, or lets
  one through with `test.use({ externalHosts: [...] })`.

A test that needs a person of its own makes one with `createTestUser`, which also writes the
profile Board keeps for everyone who signs in, so the account can be found by its address at once.

Tests run on several workers at once against the one stack, each worker with accounts of its own,
so a test may only read whole, and only delete, what its own accounts own. A wipe of a whole
collection, or an assertion on one, would meet the other workers' tests mid-way. The scheduled
functions act on the whole emulator, as they do on the whole project, so a test that runs one
asserts only on what its own accounts own.

### Helpers

- **Acting as a user:** `firestoreAs` and `callFunction` authenticate with a user's ID token, so the
  emulators apply the same rules they would to that user's browser.
- **Acting as a door display:** `newBlotchFrame` makes a Blotch frame with the Board Room widget
  installed, and `fetchDisplay` and `readDisplay` read a room as the widget does, with the room's
  display key and the frame's widget hook URL. `readPushes` and `waitForPush` read back what Board
  pushed to the frame, from the Blotch stand-in. `frameHooksOf` lists the push addresses Board
  holds for a room, and `statusAt` reads a display payload's timeline the way the widget draws it.
- **Seeding:** `seedBoard` writes a board with its lists, tasks and labels, and `seedOffice` an
  office with its rooms, each in one commit and in the shapes the app writes them. Bookings, display
  keys and door links are only ever written by the functions, so `bookRoom`, `roomsBooking`,
  `createDisplayKey`, `getDoorLink` and `roomsAdmin` make them through the callables the app uses.
  `seedDocuments` writes anything else.
- **Reading and waiting:** `readDocument` and `queryDocuments` read as the admin, and
  `waitForDocument` polls a document until a trigger has written what the test is waiting for.
- **Scheduled functions:** `runScheduledFunction` runs one now and resolves once it has finished.
  `waitUntilPassed` waits for a moment, such as a meeting's start, that the run acts on.
- **Cleaning up:** `deleteDocumentTree` removes a document and everything beneath it, which the
  REST API does not do on its own.

### Conventions

- Prefer role-based locators. Use `getDialog` rather than a bare dialog role, because select menus
  render popovers that also claim that role.
- Press and hold a button the app asks to be held with `holdToConfirm`, which holds it until the
  outcome shows rather than for a set time.
- Give waits on a Cloud Function trigger `TRIGGER_TIMEOUT`, and waits on a push to a door display
  `PUSH_TIMEOUT`. The Functions emulator runs triggers from a shared queue, so either can wait
  behind work left by earlier tests.
- Pair every "is refused" check with the owner making the same call successfully, so a refusal
  cannot pass merely because the request was malformed.
- A test that proves a suspected bug asserts the intended behavior and calls `expectSuspectedBug`
  once it has shown the request reached the code in question. The suite stays green, the report
  names the bug, and the test turns red once the bug is fixed, as a prompt to remove the call.

## The suites

- `app`: signing in with Google and out again.
- `boards` and `tasks`: boards, lists, labels, filters, drag and drop, and everything in a task.
- `collaboration`: sharing a board, and two people working on it at once.
- `planning`: sprints, the timeline, the dashboard and the agenda.
- `rooms`: offices and their members, rooms, bookings, meeting agendas and action items, and the
  walk-up page behind a room's QR code.
- `blotch`: Board as a Blotch frame's door display reads it: the room display API the Board Room
  widget is built against, the pushes that redraw a frame the moment its room changes, the minute
  by minute changes nobody writes, setting a frame up from Board, and the QR code it draws.
- `mcp`: connecting an AI app through OAuth, and the MCP server's tools.
- `security`: the Firestore and Storage rules and the callables, refusing everyone they should.

## CI

Pull requests and merges to master run the suite. The e2e composite action installs one browser,
builds the stack and runs `test:ci` for that browser's project and one shard of the suite. Each
browser's shards run as jobs of their own at the same time, and a report job merges them into one
HTML report, kept as an artifact of the run. A failed shard also keeps the stack's logs. On CI the
suite never reuses a running stack, and each test gets retries before it counts as failed.

## Troubleshooting

- **The Firestore emulator is killed partway through a run, and every later call fails with
  "socket hang up".** The Functions emulator keeps a worker process alive for every function that
  has run, and one more for each call that overlapped another, for as long as the container is up.
  Several runs at once against one stack, or one long run with many workers, outgrow the container's
  memory, and the kernel then kills the largest process. Run the full suite on a freshly started
  stack, with `stack:stop` and then `stack:start`, and give Docker more memory if it still outgrows
  it.
- **A push to a door display never arrives.** A change made in the same window as one already
  pushed is not pushed in this stack; see above. The emulator container's logs show whether
  `pingOnRoomUpdate` and `pingFrameHooks` ran.
- **A test that calls a Cloud Function gets 404.** The functions have not finished loading. The
  healthcheck waits for them, so this points at a stack started some other way.
- **Every sign-in fails, or the app talks to the real Firebase project.** The app being served is
  not the e2e build. Run `npm run build:e2e` in the client, or `stack:build`.
