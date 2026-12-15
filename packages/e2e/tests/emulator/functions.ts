/**
 * Calls into the Cloud Functions emulator the way the web app does.
 */
import { type APIRequestContext, type APIResponse } from "@playwright/test";

import { FUNCTIONS_BASE } from "./constants";
import { assertOk } from "./firestore";

/**
 * Invokes a callable function over HTTP as the owner of `idToken`, as the Functions client SDK
 * does, or with no one signed in when there is no token.
 *
 * A callable that throws an `HttpsError` answers with the matching HTTP status and an `error`
 * body naming its status, such as `PERMISSION_DENIED`. One that returns normally answers 200 with
 * a `result` body.
 */
export function callFunction(
  request: APIRequestContext,
  name: string,
  data: unknown,
  idToken?: string,
): Promise<APIResponse> {
  return request.post(`${FUNCTIONS_BASE}/${name}`, {
    headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
    data: { data },
    // The first call to a function the emulator has not run yet waits for a worker to load it,
    // which can outlast a request's default timeout. The test's own timeout still bounds the wait.
    timeout: 0,
  });
}

/**
 * Invokes a callable that a test needs to succeed, as part of setting a scene, and resolves to
 * what it returned. A refusal throws with the function's own explanation, so a broken setup step
 * fails there rather than as a puzzling assertion further on.
 */
export async function callFunctionOk<T>(
  request: APIRequestContext,
  name: string,
  data: unknown,
  idToken: string,
): Promise<T> {
  const response = await callFunction(request, name, data, idToken);
  await assertOk(response, `call ${name}`);
  const { result } = (await response.json()) as { result: T };
  return result;
}

/**
 * The status a callable refused with, such as `PERMISSION_DENIED`, read from its error body.
 */
export async function callableErrorStatus(response: APIResponse): Promise<string | undefined> {
  const body = (await response.json()) as { error?: { status?: string } };
  return body.error?.status;
}
