import { defineConfig, devices } from "@playwright/test";

/**
 * Where the suite finds the web app: the Hosting emulator, which serves the app's e2e build as
 * production's Hosting serves the real one. A run against the app's dev server instead (its
 * `start:e2e`, for live reload) sets this to that server's address.
 */
const APP_URL = process.env["E2E_APP_URL"] ?? "http://127.0.0.1:5180";

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  testDir: "./tests",
  /* Kept short so a page that stops rendering fails the assertion waiting on it, rather than
   * passing late and quietly stretching the whole suite. Waits that genuinely take longer (a
   * Cloud Function trigger, a push to a door display) pass their own timeout. */
  expect: { timeout: 15_000 },
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env["CI"],
  retries: process.env["CI"] ? 2 : 0,
  /* Workers share one stack, which holds because each worker's tests act as accounts of their own
   * and delete only what those accounts own. CI also shards the suite across machines, each with
   * a stack of its own. */
  workers: process.env["CI"] ? 2 : 3,
  /* On CI each shard writes a blob of its results for a later job to merge into the one HTML
   * report, and lists each test as it runs so the job log reads on its own. Locally the HTML
   * report is written directly. */
  reporter: process.env["CI"] ? [["list"], ["blob"]] : "html",
  use: {
    baseURL: APP_URL,
    /* Actions have no timeout by default, so a click aimed at an element that never renders would
     * otherwise wait out the whole test. */
    actionTimeout: 15_000,
    trace: "on-first-retry",
    video: "retain-on-failure",
  },

  /* The suite runs in both because a browser can report the same page differently, and the app
   * can depend on a report without anyone noticing. Every test runs in each unless it says why it
   * cannot. */
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
  ],

  /* Starts the stack unless one is already up, attached, so it stops when the run ends. The suite
   * waits for the room display API to refuse it, which it does once Hosting is up and the
   * functions behind it have loaded: until then Hosting answers 404 for it. Playwright counts a 401
   * as ready. On CI a fresh stack is always started. */
  webServer: {
    command: "docker compose up",
    url: `${APP_URL}/api/v1/rooms/display`,
    timeout: 5 * 60_000,
    reuseExistingServer: !process.env["CI"],
    stdout: "pipe",
    stderr: "pipe",
  },
});
