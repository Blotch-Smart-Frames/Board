import { describe, expect, it, vi } from "vitest";

vi.mock("../firebase", () => ({ getDb: vi.fn(() => "default-db") }));
vi.mock("../mcp/config", () => ({
  APP_URL: { value: () => "https://board.test/" },
  createMcpConfig: (url: string) => ({ appUrl: url.replace(/\/$/, "") }),
}));
vi.mock("./config", () => ({
  googleOAuthConfig: (appUrl: string) => ({ clientId: "id", clientSecret: "secret", tokenKey: "key", appUrl }),
}));

import { resolveGoogleDeps } from "./deps";

describe("resolveGoogleDeps", () => {
  it("fills in the database, fetch, clock and Google config", () => {
    expect(resolveGoogleDeps()).toEqual({
      db: "default-db",
      fetch: globalThis.fetch,
      now: Date.now,
      config: { clientId: "id", clientSecret: "secret", tokenKey: "key", appUrl: "https://board.test" },
    });
  });

  it("keeps what the caller gives", () => {
    const deps = { db: "db" as never, fetch: vi.fn(), now: () => 1, config: { appUrl: "x" } as never };
    expect(resolveGoogleDeps(deps)).toEqual(deps);
  });
});
