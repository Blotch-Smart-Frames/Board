/**
 * A stand-in for Blotch's live push server, the host a Blotch frame's widget hook URL points at.
 *
 * A door display running Blotch's Board Room widget sends Board its widget hook URL with every
 * fetch, and Board calls that URL whenever the room changes, so the frame draws the room afresh.
 * This server takes those calls in place of Blotch: it answers each the way Blotch's push server
 * does, with an empty 200 whatever the frame or install, and keeps a record of it for the suite to
 * read back.
 *
 * It listens twice. On HTTPS, under the host the compose file gives it, it is the push server the
 * functions call. On plain HTTP, published to the suite, it serves the record:
 *
 * - `GET /__test/pings?deviceUid=…` lists the calls made for a frame, oldest first.
 * - `GET /__test/ca.pem` is the certificate the HTTPS side presents, for the emulator container to
 *   trust.
 * - `GET /__test/health` answers once both sides listen.
 *
 * Every test gives its frames ids of their own, so the record needs no clearing between tests.
 */
import { readFileSync } from "node:fs";
import { createServer as createHttpServer, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";

const HOOK_PATH = /^\/hook\/frame\/([^/]+)\/widget\/([^/]+)$/;

type Ping = {
  readonly deviceUid: string;
  readonly installedWidgetUid: string;
  readonly method: string;
  readonly at: number;
};

const pings: Ping[] = [];

const certificate = readFileSync("/app/tls/cert.pem", "utf8");

const send = (response: ServerResponse, status: number, body = "", type = "text/plain") => {
  response.writeHead(status, { "content-type": type });
  response.end(body);
};

const hooks = createHttpsServer(
  { key: readFileSync("/app/tls/key.pem"), cert: certificate },
  (request, response) => {
    const { pathname } = new URL(request.url ?? "/", "https://live.blotch.app");
    const match = HOOK_PATH.exec(pathname);
    if (!match) {
      send(response, 404);
      return;
    }
    pings.push({
      deviceUid: decodeURIComponent(match[1] as string),
      installedWidgetUid: decodeURIComponent(match[2] as string),
      method: request.method ?? "",
      at: Date.now(),
    });
    send(response, 200);
  },
);

const testRoutes = createHttpServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (url.pathname === "/__test/health") {
    send(response, 200, "ok");
    return;
  }
  if (url.pathname === "/__test/ca.pem") {
    send(response, 200, certificate, "application/x-pem-file");
    return;
  }
  if (url.pathname === "/__test/pings" && request.method === "GET") {
    const deviceUid = url.searchParams.get("deviceUid");
    const matching = pings.filter((ping) => !deviceUid || ping.deviceUid === deviceUid);
    send(response, 200, JSON.stringify(matching), "application/json");
    return;
  }
  send(response, 404);
});

hooks.listen(443);
testRoutes.listen(8080);
