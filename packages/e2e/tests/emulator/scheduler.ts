/**
 * Runs scheduled functions on demand. The Functions emulator never runs one on its schedule, and
 * a v2 scheduled function cannot be run through the Pub/Sub topic the emulator creates for it, so
 * the suite calls it as Cloud Scheduler does.
 */
import { type APIRequestContext } from "@playwright/test";

import { FIREBASE_PROJECT_ID, FUNCTIONS_EMULATOR_HOST, FUNCTIONS_REGION } from "./constants";
import { assertOk } from "./firestore";

/**
 * Runs the scheduled function `name` once, as Cloud Scheduler would for a run scheduled now, and
 * resolves once the run has finished.
 *
 * Cloud Scheduler calls a v2 scheduled function over HTTP, naming the time the run was scheduled
 * for in a header. The emulator serves the function on its route for event-triggered functions,
 * under its own key for it, which ends in its index among the function's triggers.
 *
 * The function acts on the whole emulator, as it does on the whole project in production, so a
 * test only asserts on what its own accounts own.
 */
export async function runScheduledFunction(
  request: APIRequestContext,
  name: string,
): Promise<void> {
  const response = await request.post(
    `http://${FUNCTIONS_EMULATOR_HOST}/functions/projects/${FIREBASE_PROJECT_ID}/triggers/${FUNCTIONS_REGION}-${name}-0`,
    {
      headers: { "X-CloudScheduler-ScheduleTime": new Date().toISOString() },
      data: {},
      // A function the emulator has not run yet waits for a worker to load it.
      timeout: 0,
    },
  );
  await assertOk(response, `run the scheduled function ${name}`);
}

/**
 * Leeway for the emulator container's clock, which the scheduled functions read, running a little
 * apart from the suite's.
 */
const CLOCK_LEEWAY_MS = 1_000;

/**
 * Waits until the stack's clock has passed `at`, in epoch milliseconds, for a test whose subject
 * is something the scheduled functions do once a moment has come, such as a meeting starting.
 */
export async function waitUntilPassed(at: number): Promise<void> {
  const wait = at + CLOCK_LEEWAY_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}
