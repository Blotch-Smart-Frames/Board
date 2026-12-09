import { describe, expect, it, vi } from "vitest";
import type { Request as FunctionsRequest } from "firebase-functions/v2/https";

vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("firebase-functions/params", () => ({
  defineString: () => ({ value: () => "https://board.test" }),
}));
// Shim onRequest to return the raw handler so tests can invoke it directly.
vi.mock("firebase-functions/v2/https", () => ({
  onRequest: (_opts: unknown, handler: unknown) => handler,
}));
vi.mock("../firebase", () => ({ getDb: vi.fn(), getBucket: vi.fn() }));
vi.mock("../mcp/app", () => ({ createMcpApp: vi.fn() }));

import { getBucket, getDb } from "../firebase";
import { createMcpApp } from "../mcp/app";
import { mcp } from "./mcp";

describe("mcp", () => {
  const handler = mcp as unknown as (
    req: FunctionsRequest,
    res: ReturnType<typeof fakeResponse>,
  ) => Promise<void>;
  const fakeResponse = () => ({ status: vi.fn(), setHeader: vi.fn(), write: vi.fn(), end: vi.fn() });
  const get = (path: string) =>
    ({ method: "GET", originalUrl: path, url: path, headers: {} }) as unknown as FunctionsRequest;

  it("builds the app on first request, reuses it, and answers through Express", async () => {
    vi.mocked(getDb).mockReturnValue({} as never);
    const app = vi.fn(async (request: Request) => new Response(new URL(request.url).pathname, { status: 202 }));
    vi.mocked(createMcpApp).mockReturnValue(app);

    const first = fakeResponse();
    await handler(get("/mcp"), first);
    await handler(get("/oauth/authorize"), fakeResponse());

    expect(createMcpApp).toHaveBeenCalledTimes(1);
    expect(vi.mocked(createMcpApp).mock.calls[0]![0].config).toEqual({
      appUrl: "https://board.test",
      issuer: "https://board.test",
      resourceUrl: "https://board.test/mcp",
    });
    expect(app.mock.calls.map(([request]) => request.url)).toEqual([
      "https://board.test/mcp",
      "https://board.test/oauth/authorize",
    ]);
    expect(first.status).toHaveBeenCalledWith(202);
    expect(Buffer.concat(first.write.mock.calls.map(([chunk]) => chunk)).toString()).toBe("/mcp");
  });

  it("deletes attachment files from the default bucket, ignoring missing ones", async () => {
    const file = { delete: vi.fn().mockResolvedValue(undefined) };
    const bucket = { file: vi.fn(() => file) };
    vi.mocked(getBucket).mockReturnValue(bucket as never);
    vi.mocked(getDb).mockReturnValue({} as never);
    vi.mocked(createMcpApp).mockReturnValue(vi.fn(async () => new Response(null)));
    // The app is built once per instance; any request makes sure it exists.
    await handler(get("/mcp"), fakeResponse());
    const { deleteStoragePaths } = vi.mocked(createMcpApp).mock.calls[0]![0];

    await deleteStoragePaths(["boards/b1/a.png", "boards/b1/b.pdf"]);

    expect(bucket.file.mock.calls).toEqual([["boards/b1/a.png"], ["boards/b1/b.pdf"]]);
    expect(file.delete).toHaveBeenCalledTimes(2);
    expect(file.delete).toHaveBeenCalledWith({ ignoreNotFound: true });
  });
});
