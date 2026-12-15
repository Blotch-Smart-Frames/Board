/**
 * Keeps the browsers the suite drives off the internet, apart from the one script Google sign-in
 * cannot start without.
 *
 * Every request a page makes passes through {@link guardEgress}. The stack's own hosts are let
 * through, Google's sign-in loader is let through, the outside hosts the app and the Auth
 * emulator's sign-in popup load from are answered with fakes, and anything else is refused and
 * recorded, so a request nobody planned for shows up instead of quietly reaching a real service.
 *
 * A spec that stubs one of these hosts itself, with `page.route`, keeps its stub: Playwright offers
 * a request to the page's routes before the context's.
 *
 * The loader's files are fetched once per worker and handed to every later page from memory, since
 * a context with a route installed keeps no HTTP cache of its own.
 */
import { type BrowserContext, type Request, type Route } from "@playwright/test";

/**
 * The hosts the docker stack answers on: the web app, every emulator and the Blotch stand-in's
 * test routes, all published on the loopback.
 */
const STACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Google's script loader. The Firebase Auth SDK loads it before opening a sign-in popup, the
 * emulator's popup included, and opens no popup at all when it cannot, so it is let through until
 * the stack serves its own copy.
 */
export const RUNTIME_HOSTS: readonly string[] = ["apis.google.com"];

/**
 * A runtime file as its host answered it, kept so later pages are handed the same answer.
 */
type RuntimeFile = {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: Buffer;
};

/**
 * Headers that describe how the host sent a file rather than the file itself. A fetched body is
 * already decoded and its length is known, so passing these on would describe a body the page is
 * not given.
 */
const TRANSFER_HEADERS = new Set(["content-encoding", "content-length", "transfer-encoding"]);

/**
 * Every runtime file fetched in this worker, by URL, for the rest of its run.
 */
const runtimeFiles = new Map<string, Promise<RuntimeFile>>();

/**
 * Hands a page a runtime file, fetching it the first time any page in the worker asks for it.
 * Should the fetch fail, the file is forgotten so the next page tries again, and this page's
 * request goes out as it would have without the guard.
 */
async function fulfillRuntimeFile(route: Route, url: string): Promise<void> {
  let file = runtimeFiles.get(url);
  if (!file) {
    file = route.fetch().then(async (response) => ({
      status: response.status(),
      headers: Object.fromEntries(
        Object.entries(response.headers()).filter(
          ([name]) => !TRANSFER_HEADERS.has(name.toLowerCase()),
        ),
      ),
      body: await response.body(),
    }));
    runtimeFiles.set(url, file);
  }

  try {
    await route.fulfill(await file);
  } catch {
    runtimeFiles.delete(url);
    // The page may have closed while the file was fetched, and then there is no one to answer.
    await route.fallback().catch(() => undefined);
  }
}

/**
 * Lets a page read a fake from another origin, as the real hosts allow.
 */
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
};

/**
 * How a fake answers: the status and body the real host would give a caller it cannot serve.
 */
type FakeAnswer = {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
};

const EMPTY_STYLESHEET: FakeAnswer = { status: 200, contentType: "text/css", body: "" };

/**
 * The fake answer for a request to an outside host the app or the sign-in popup is known to load
 * from, or nothing when the request is to none of them.
 *
 * - The web app links Font Awesome's stylesheet from Blotch's CDN; the icons it draws only decorate.
 * - The Auth emulator's sign-in popup styles itself from unpkg and Google Fonts; it works unstyled.
 * - Google's APIs, which the app calls once someone gives it access to their Google Calendar,
 *   refuse the call as they refuse one without a valid token. A test of calendar sync stubs them.
 * - Every host under the reserved `.invalid` domain is unavailable.
 */
function fakeAnswerFor(url: URL): FakeAnswer | undefined {
  switch (url.hostname) {
    case "cdn.blotch.app":
    case "unpkg.com":
    case "fonts.googleapis.com":
      return EMPTY_STYLESHEET;
    case "fonts.gstatic.com":
      return { status: 404, contentType: "text/plain", body: "Not found" };
    case "www.googleapis.com":
      return {
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: 401, message: "Google's APIs are not reachable from the e2e stack." },
        }),
      };
  }
  if (url.hostname.endsWith(".invalid")) {
    return {
      status: 503,
      contentType: "text/plain",
      body: "This service does not exist in the end-to-end stack.",
    };
  }
  return undefined;
}

/**
 * Whether a request may go out as it is: to the stack, to a host the test opted into, or a URL
 * that never leaves the browser.
 */
function isAllowed(url: URL, extraHosts: readonly string[]): boolean {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return true;
  }
  return STACK_HOSTS.has(url.hostname) || extraHosts.includes(url.hostname);
}

/**
 * Answers one request a guarded context makes: through, faked, or refused.
 */
async function handle(
  route: Route,
  request: Request,
  extraHosts: readonly string[],
  refused: string[],
): Promise<void> {
  const url = new URL(request.url());
  if (RUNTIME_HOSTS.includes(url.hostname) && request.method() === "GET") {
    await fulfillRuntimeFile(route, request.url());
    return;
  }
  if (isAllowed(url, extraHosts)) {
    await route.fallback();
    return;
  }

  const fake = fakeAnswerFor(url);
  if (fake) {
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }
    await route.fulfill({ ...fake, headers: CORS_HEADERS });
    return;
  }

  refused.push(request.url());
  // cspell:disable-next-line -- Playwright's name for a request the client blocked.
  await route.abort("blockedbyclient");
}

/**
 * Puts `context` behind the guard this module describes, letting `extraHosts` through as well for
 * a test that genuinely needs one of them.
 *
 * @returns The URLs refused so far, which grows as the context makes more requests, so a test can
 *   check that nothing unplanned went out.
 */
export async function guardEgress(
  context: BrowserContext,
  extraHosts: readonly string[] = [],
): Promise<readonly string[]> {
  const refused: string[] = [];
  await context.route("**/*", (route, request) => handle(route, request, extraHosts, refused));
  return refused;
}
