/**
 * A stand-in for the metadata server every Cloud Functions instance can reach, which hands the
 * function the identity of its service account.
 *
 * The Admin SDK asks it for an access token before every call it makes to a Google API, a call to
 * the Cloud Tasks emulator included, whenever the function was given no other credentials, as no
 * function in the stack is. Without an answer, a function that enqueues a task fails before it
 * reaches the emulator. This server answers the three questions the Admin SDK asks, with a token
 * no Google API accepts, and nothing else: a client probing whether it runs on Google Cloud finds
 * that it does not.
 *
 * The compose file gives it the metadata server's host name, so the Admin SDK finds it unchanged.
 */
import { createServer, type ServerResponse } from "node:http";

const PROJECT_ID = "demo-board";

const send = (response: ServerResponse, status: number, body: string, type = "text/plain") => {
  response.writeHead(status, { "content-type": type });
  response.end(body);
};

const server = createServer((request, response) => {
  const { pathname } = new URL(request.url ?? "/", "http://metadata.google.internal");
  // Every client sends this header, and the real server refuses a request without it.
  if (request.headers["metadata-flavor"] !== "Google") {
    send(response, 403, "Missing Metadata-Flavor: Google header.");
    return;
  }

  switch (pathname) {
    case "/computeMetadata/v1/instance/service-accounts/default/token":
      send(
        response,
        200,
        JSON.stringify({
          access_token: "e2e-access-token",
          expires_in: 3600,
          token_type: "Bearer",
        }),
        "application/json",
      );
      return;
    case "/computeMetadata/v1/instance/service-accounts/default/email":
      send(response, 200, `e2e@${PROJECT_ID}.iam.gserviceaccount.com`);
      return;
    case "/computeMetadata/v1/project/project-id":
      send(response, 200, PROJECT_ID);
      return;
    case "/__test/health":
      send(response, 200, "ok");
      return;
  }
  send(response, 404, "Not found");
});

server.listen(80);
