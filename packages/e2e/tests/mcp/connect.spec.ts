/**
 * Connecting an AI app to Board through the consent page, as a person adding Board to Claude or
 * ChatGPT does: the app sends their browser to Board's authorization endpoint, Board shows them who
 * is asking and where the answer goes, and their choice sends the browser back to the app with a
 * code it can trade for tokens, or with a refusal.
 *
 * The app here is a desktop one, listening on the loopback for the browser to come back. Nothing
 * actually listens: the test catches the browser's request for the app's address and reads the
 * answer Board put in it.
 */
import { type Page } from "@playwright/test";

import { queryDocuments } from "../emulator/firestore";
import { expect, test } from "../fixtures/test-fixtures";
import { signInWithGoogle } from "../fixtures/util";
import { initialize } from "./mcp-client";
import {
  authorizationUrl,
  exchangeCode,
  ISSUER,
  LOOPBACK_REDIRECT_URI,
  newPkce,
  registerClient,
} from "./oauth-client";

const APP_NAME = "E2E Desktop Assistant";

/**
 * Answers the browser's return to the app with a page of its own, so the consent page's redirect
 * lands somewhere, and resolves to the address the browser came back to.
 */
async function catchReturnToApp(page: Page): Promise<() => Promise<URL>> {
  await page.route(`${new URL(LOOPBACK_REDIRECT_URI).origin}/**`, (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<p>Back in the app.</p>" }),
  );
  return async () => {
    await page.waitForURL((url) => url.href.startsWith(LOOPBACK_REDIRECT_URI));
    return new URL(page.url());
  };
}

/**
 * The consent page's heading for this app, which shows once the request has loaded.
 */
const consentHeading = (page: Page) =>
  page.getByRole("heading", { name: `Connect ${APP_NAME} to Board` });

test.describe("MCP - Connecting an app", () => {
  test("connects an app once the signed-in person allows it", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const client = await registerClient(request, { name: APP_NAME });
    const pkce = newPkce();
    const returnedToApp = await catchReturnToApp(page);

    await page.goto(authorizationUrl(client, pkce, { state: "state-from-the-app" }));

    await expect(consentHeading(page)).toBeVisible();
    await expect(
      page.getByText(`${APP_NAME} is asking to use Board on your behalf.`),
    ).toBeVisible();
    // Whose boards the app is asking for, and where the answer goes, so the person can tell a
    // request they started from one someone else sent them.
    await expect(page.getByText("Signed in as")).toBeVisible();
    await expect(page.getByText(testUser.email)).toBeVisible();
    await expect(page.getByText("127.0.0.1", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "This app runs on your computer" }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Allow" }).click();

    const returned = await returnedToApp();
    expect(returned.searchParams.get("state")).toBe("state-from-the-app");
    expect(returned.searchParams.get("iss")).toBe(ISSUER);
    const code = returned.searchParams.get("code");
    expect(code).toBeTruthy();

    // The code is the app's way in: traded for tokens, it opens an MCP session as this person.
    const tokens = await exchangeCode(request, client, code as string, pkce);
    expect(tokens.scope.split(" ")).toContain("boards");
    await initialize(request, tokens.access_token);

    const grants = await queryDocuments<{ clientName: string }>(request, "oauthGrants", [
      { fieldPath: "uid", op: "EQUAL", value: testUser.uid },
      { fieldPath: "clientId", op: "EQUAL", value: client.clientId },
    ]);
    expect(grants.map(({ data }) => data.clientName)).toEqual([APP_NAME]);
  });

  test("asks someone signed out to sign in, then shows them the request", async ({
    page,
    request,
    testUser,
  }) => {
    const client = await registerClient(request, { name: APP_NAME });
    const returnedToApp = await catchReturnToApp(page);

    await page.goto(authorizationUrl(client, newPkce()));
    await signInWithGoogle(page, testUser);

    await expect(consentHeading(page)).toBeVisible();
    await page.getByRole("button", { name: "Allow" }).click();
    expect((await returnedToApp()).searchParams.get("code")).toBeTruthy();
  });

  test("sends the app a refusal when the person cancels, and spends the request", async ({
    authenticatedPage: page,
    request,
  }) => {
    const client = await registerClient(request, { name: APP_NAME });
    const returnedToApp = await catchReturnToApp(page);

    await page.goto(authorizationUrl(client, newPkce(), { state: "state-from-the-app" }));
    await expect(consentHeading(page)).toBeVisible();
    const consentPage = page.url();
    await page.getByRole("button", { name: "Cancel" }).click();

    const returned = await returnedToApp();
    expect(returned.searchParams.get("error")).toBe("access_denied");
    expect(returned.searchParams.get("state")).toBe("state-from-the-app");
    expect(returned.searchParams.get("iss")).toBe(ISSUER);
    expect(returned.searchParams.get("code")).toBeNull();

    // A request is decided once, so the consent page can't be used to approve it afterwards.
    await page.goto(consentPage);
    await expect(page.getByRole("heading", { name: "Can't connect this app" })).toBeVisible();
    await expect(page.getByText("has expired or was already used")).toBeVisible();
    await expect(page.getByRole("button", { name: "Allow" })).toHaveCount(0);
  });

  test("shows a link with no request, or one Board never made, as one that can't connect", async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/connect");
    await expect(page.getByRole("heading", { name: "Can't connect this app" })).toBeVisible();
    await expect(page.getByText("This link is missing its connection request.")).toBeVisible();

    await page.goto("/connect?request=a-request-board-never-made");
    await expect(page.getByRole("heading", { name: "Can't connect this app" })).toBeVisible();
    await expect(page.getByText("has expired or was already used")).toBeVisible();
    await expect(page.getByRole("button", { name: "Allow" })).toHaveCount(0);
  });
});
