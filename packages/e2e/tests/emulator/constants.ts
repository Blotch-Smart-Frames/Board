/**
 * Where the suite reaches the stack. Every address is the IPv4 loopback rather than `localhost`,
 * which resolves to IPv6 first, where nothing listens.
 */

/**
 * The stack's project. A `demo-` project exists only in the emulators, so nothing the suite does
 * can reach a real one.
 */
export const FIREBASE_PROJECT_ID = "demo-board";

export const AUTH_EMULATOR_HOST = "127.0.0.1:9180";
export const FIRESTORE_EMULATOR_HOST = "127.0.0.1:8180";
export const STORAGE_EMULATOR_HOST = "127.0.0.1:9181";
export const FUNCTIONS_EMULATOR_HOST = "127.0.0.1:5181";

/**
 * The Hosting emulator: the web app, and the `/api`, `/mcp` and `/oauth` paths it hands to the
 * functions, as production's Hosting does. It is also the origin the functions are told the app
 * lives at, so the links they build (a door display's QR code, the MCP server's OAuth issuer) point
 * here.
 */
export const HOSTING_URL = "http://127.0.0.1:5180";

/**
 * The Blotch stand-in's test routes, where a test reads back the pushes Board sent door displays.
 */
export const BLOTCH_LIVE_TEST_URL = "http://127.0.0.1:9183";

/**
 * Every callable and task function is deployed to this one region, and the emulator serves each
 * under a path that names it.
 */
export const FUNCTIONS_REGION = "us-central1";

/**
 * The database's resource name, which the REST API's batch calls expect in every document name
 * they are given, as opposed to the URLs below, which address documents relative to it.
 */
export const FIRESTORE_DATABASE = `projects/${FIREBASE_PROJECT_ID}/databases/(default)`;
export const FIRESTORE_BASE = `http://${FIRESTORE_EMULATOR_HOST}/v1/${FIRESTORE_DATABASE}/documents`;
export const FUNCTIONS_BASE = `http://${FUNCTIONS_EMULATOR_HOST}/${FIREBASE_PROJECT_ID}/${FUNCTIONS_REGION}`;

/**
 * The bearer token every emulator accepts as the admin, bypassing the security rules. Seeding and
 * cleanup use it; anything checking a rule sends a real user's ID token instead.
 */
export const EMULATOR_ADMIN_TOKEN = "owner";

/**
 * The API key the e2e build of the web app carries. The Auth emulator accepts any key, but its
 * endpoints still require one.
 */
export const API_KEY = "demo-api-key";
