// Healthcheck for the Firebase emulator container, run inside it by docker compose. It succeeds
// once the emulators can serve a test, and fails until then.
//
// An open port is not enough. The Functions emulator listens straight away but loads the
// functions afterwards, answering 404 for every one of them until it has, and it registers them
// in a burst rather than all at once. So the check reads how many functions are loaded, waits a
// moment, and reads again: it passes only when some are loaded and the count has stopped moving.
// The Hosting emulator has to be serving the web app too, which it can only do once the compose
// file has mounted the app's e2e build.
//
// It keeps checking every emulator the suite talks to for as long as the container runs, so one
// that dies on its own, as the Firestore emulator's JVM does when the container runs out of
// memory, turns the container unhealthy rather than leaving every test to fail against it.
//
// It sets the exit code rather than calling `process.exit`, and lets the process end on its own
// once its requests have settled.

const LOADED_FUNCTIONS_URL = "http://localhost:5181/backends";

// The root of each emulator, which answers once it serves requests. Some answer it with an error
// status, having nothing there, which still shows they are up.
const EMULATOR_URLS = [
  "http://localhost:9180/", // Auth
  "http://localhost:8180/", // Firestore
  "http://localhost:9181/", // Storage
  "http://localhost:8186/", // Pub/Sub
  "http://localhost:9182/", // Cloud Tasks
];

const WEB_APP_URL = "http://localhost:5180/";

// Long enough to span the burst in which the functions register, short enough to leave most of
// the healthcheck's timeout unused.
const SETTLE_MS = 1000;

type LoadedFunctions = {
  readonly backends: readonly {
    readonly functionTriggers: readonly unknown[];
  }[];
};

const countLoadedFunctions = async (): Promise<number> => {
  const response = await fetch(LOADED_FUNCTIONS_URL);
  const { backends } = (await response.json()) as LoadedFunctions;
  return backends.reduce((total, backend) => total + backend.functionTriggers.length, 0);
};

const answers = async (url: string, { mustSucceed = false } = {}): Promise<boolean> => {
  try {
    const response = await fetch(url);
    await response.body?.cancel();
    return response.ok || !mustSucceed;
  } catch {
    return false;
  }
};

const isReady = async (): Promise<boolean> => {
  const answering = await Promise.all([
    ...EMULATOR_URLS.map((url) => answers(url)),
    answers(WEB_APP_URL, { mustSucceed: true }),
  ]);
  if (answering.includes(false)) return false;

  const before = await countLoadedFunctions();
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const after = await countLoadedFunctions();

  return before > 0 && before === after;
};

try {
  process.exitCode = (await isReady()) ? 0 : 1;
} catch {
  process.exitCode = 1;
}
