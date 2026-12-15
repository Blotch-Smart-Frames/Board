/**
 * The fixtures every spec builds on: the accounts it acts as, signed-in browsers for them, and the
 * guard that keeps those browsers off the internet.
 */
import {
  test as base,
  type BrowserContext,
  expect,
  type Page,
  type PlaywrightWorkerArgs,
  type TestInfo,
} from "@playwright/test";

import { createTestUser, type TestUser, withFreshToken } from "../emulator/accounts";
import { deleteDocumentTree } from "../emulator/firestore";
import { clearAccounts } from "../emulator/teardown";
import { guardEgress } from "./egress";
import { signInFromSignInPage } from "./util";

/**
 * How long a Cloud Function trigger may take to act on the write that set it off. The Functions
 * emulator runs triggers from a shared queue, so one can wait behind work other tests left.
 */
export const TRIGGER_TIMEOUT = 60_000;

/**
 * How long Board may take to push to a door display after a room changes. It gathers a room's
 * changes into short windows and pushes at the end of each, through Cloud Tasks, which the change's
 * own trigger has to reach first.
 */
export const PUSH_TIMEOUT = 60_000;

/**
 * Accounts other than the test account, made once per worker and shared by every test the worker
 * runs, so a test that needs a second person pays nothing for one.
 */
type SharedAccounts = {
  readonly teammate: TestUser;
  readonly intruder: TestUser;
};

/**
 * Makes an account for a worker-scoped fixture.
 */
async function createWorkerAccount(
  playwright: PlaywrightWorkerArgs["playwright"],
  options: Parameters<typeof createTestUser>[1],
): Promise<TestUser> {
  const request = await playwright.request.newContext();
  try {
    return await createTestUser(request, options);
  } finally {
    await request.dispose();
  }
}

/**
 * Notes on the test's report each request {@link guardEgress} refused, so an outside call nobody
 * planned for is visible in the report rather than only as a page that quietly went without.
 */
function reportRefusedRequests(testInfo: TestInfo, refused: readonly string[]): void {
  for (const url of new Set(refused)) {
    testInfo.annotations.push({ type: "refused request", description: url });
  }
}

export const test = base.extend<
  {
    /**
     * The account most tests act as, one per worker, which asking for also strips of its boards,
     * offices and preferences, so each test starts it from nothing. Workers run side by side
     * against one emulator, each with accounts of its own, so a test only ever sees what its own
     * worker's tests made.
     */
    testUser: TestUser;
    /**
     * A page signed in as `testUser`, showing the app.
     */
    authenticatedPage: Page;
    /**
     * A second person, for sharing a board or an office with: stripped, like `testUser`, of
     * everything they had.
     */
    teammate: TestUser;
    /**
     * Someone who is given nothing, for checking that what the others share stays theirs.
     */
    intruder: TestUser;
    /**
     * Opens a browser of its own for one person and signs them in, for a test that drives two
     * people at once. Each call is a separate browser context, so the people share no session,
     * storage or socket, just as two people on two machines would not.
     */
    pageAs: (account: TestUser) => Promise<Page>;
    /**
     * Paths of documents the test wrote, each deleted with everything beneath it once the test
     * ends, pass or fail. For documents outside what the accounts' clean-up reaches.
     */
    leftovers: string[];
    /**
     * Hosts beyond the stack that a test's browsers may reach, set with `test.use`. Every other
     * outside host is faked or refused; see {@link guardEgress}.
     */
    externalHosts: readonly string[];
  },
  {
    /**
     * The account behind `testUser`, made once per worker and kept for every test the worker runs.
     */
    testAccount: TestUser;
    sharedAccounts: SharedAccounts;
  }
>({
  testAccount: [
    async ({ playwright }, use) => {
      await use(await createWorkerAccount(playwright, { label: "user", displayName: "Test User" }));
    },
    { scope: "worker" },
  ],

  sharedAccounts: [
    async ({ playwright }, use) => {
      const [teammate, intruder] = await Promise.all([
        createWorkerAccount(playwright, { label: "teammate", displayName: "Tess Teammate" }),
        createWorkerAccount(playwright, { label: "intruder", displayName: "Ivan Intruder" }),
      ]);
      await use({ teammate, intruder });
    },
    { scope: "worker" },
  ],

  testUser: async ({ request, testAccount }, use) => {
    await clearAccounts(request, [testAccount.uid]);
    await use(await withFreshToken(request, testAccount));
  },

  teammate: async ({ request, sharedAccounts }, use) => {
    await clearAccounts(request, [sharedAccounts.teammate.uid]);
    await use(await withFreshToken(request, sharedAccounts.teammate));
  },

  intruder: async ({ request, sharedAccounts }, use) => {
    await clearAccounts(request, [sharedAccounts.intruder.uid]);
    await use(await withFreshToken(request, sharedAccounts.intruder));
  },

  authenticatedPage: async ({ page, testUser }, use) => {
    await signInFromSignInPage(page, testUser);
    await use(page);
  },

  // A context made with `browser.newContext` takes none of the config's `use` options, so the base
  // URL and the device profile are handed over explicitly, making every person's browser the one
  // the default page gets.
  pageAs: async (
    { browser, baseURL, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, externalHosts },
    use,
    testInfo,
  ) => {
    const contexts: BrowserContext[] = [];
    const refused: (readonly string[])[] = [];

    await use(async (account) => {
      const context = await browser.newContext({
        baseURL,
        viewport,
        userAgent,
        deviceScaleFactor,
        isMobile,
        hasTouch,
      });
      contexts.push(context);
      // The fixture's own context is guarded by the `context` override below; one made here is
      // not, so it is guarded by hand.
      refused.push(await guardEgress(context, externalHosts));
      const page = await context.newPage();
      await signInFromSignInPage(page, account);
      return page;
    });

    await Promise.all(contexts.map((context) => context.close()));
    reportRefusedRequests(testInfo, refused.flat());
  },

  leftovers: async ({ request }, use) => {
    const paths: string[] = [];
    await use(paths);
    await Promise.all(paths.map((path) => deleteDocumentTree(request, path)));
  },

  externalHosts: [[], { option: true }],

  // Every page a test opens in its default context, the sign-in popup and a second tab included,
  // goes through the guard.
  context: async ({ context, externalHosts }, use, testInfo) => {
    const refused = await guardEgress(context, externalHosts);
    await use(context);
    reportRefusedRequests(testInfo, refused);
  },
});

export { expect };
