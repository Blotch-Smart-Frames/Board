import { describe, expect, it, vi } from "vitest";
import type { Request as FunctionsRequest } from "firebase-functions/v2/https";

vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("firebase-functions/params", () => ({
  defineString: (name: string) => ({
    value: () => (name === "FRAME_HOOK_HOSTS" ? "live.blotch.app, staging.blotch.app" : "https://board.test/"),
  }),
  defineSecret: () => ({ value: () => "door-secret" }),
}));
// Shim onRequest to return the raw handler so tests can invoke it directly.
vi.mock("firebase-functions/v2/https", () => ({
  onRequest: (_opts: unknown, handler: unknown) => handler,
}));
vi.mock("../firebase", () => ({ getDb: vi.fn() }));
vi.mock("../api/app", () => ({ createApiApp: vi.fn() }));
vi.mock("firebase-admin/functions", () => ({ getFunctions: () => ({ taskQueue: () => ({ enqueue: vi.fn() }) }) }));

import { createApiApp } from "../api/app";
import { getDb } from "../firebase";
import { api } from "./api";

describe("api", () => {
  const handler = api as unknown as (
    req: FunctionsRequest,
    res: ReturnType<typeof fakeResponse>,
  ) => Promise<void>;
  const fakeResponse = () => ({ status: vi.fn(), setHeader: vi.fn(), write: vi.fn(), end: vi.fn() });
  const get = (path: string) =>
    ({ method: "GET", originalUrl: path, url: path, headers: {} }) as unknown as FunctionsRequest;

  it("builds the app on first request, reuses it, and answers through Express", async () => {
    const db = {};
    vi.mocked(getDb).mockReturnValue(db as never);
    const app = vi.fn(async (request: Request) => new Response(new URL(request.url).pathname, { status: 200 }));
    vi.mocked(createApiApp).mockReturnValue(app);

    const first = fakeResponse();
    await handler(get("/api/v1/rooms/display"), first);
    await handler(get("/api/v1/other"), fakeResponse());

    expect(createApiApp).toHaveBeenCalledTimes(1);
    expect(createApiApp).toHaveBeenCalledWith({
      db,
      appUrl: "https://board.test",
      doorSecret: "door-secret",
      hookHosts: ["live.blotch.app", "staging.blotch.app"],
      google: {
        clientId: "https://board.test/",
        clientSecret: "door-secret",
        tokenKey: "door-secret",
        appUrl: "https://board.test",
      },
      enqueueSync: expect.any(Function),
    });
    expect(app.mock.calls.map(([request]) => request.url)).toEqual([
      "https://board.test/api/v1/rooms/display",
      "https://board.test/api/v1/other",
    ]);
    expect(first.status).toHaveBeenCalledWith(200);
    expect(Buffer.concat(first.write.mock.calls.map(([chunk]) => chunk)).toString()).toBe("/api/v1/rooms/display");
  });
});
