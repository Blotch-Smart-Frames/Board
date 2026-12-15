import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
// Shim onCall to return the raw handler so the exported callable can be
// invoked directly, and HttpsError as a plain Error carrying `code`.
vi.mock("firebase-functions/v2/https", () => {
  class HttpsError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  }
  return { HttpsError, onCall: (_opts: unknown, handler: unknown) => handler };
});
vi.mock("../firebase", () => ({ getDb: vi.fn() }));

import { getDb } from "../firebase";
import { createFakeFirestore } from "../testing/fake-firestore";
import { LOOKUP_LIMIT, findUserByEmail } from "./find-user-by-email";

const NOW = Date.UTC(2026, 9, 13, 9, 0, 0);

type Callable = (request: CallableRequest<unknown>) => Promise<unknown>;
const find = findUserByEmail as unknown as Callable;

const asUser = (data: unknown, uid = "u-alice") =>
  ({ auth: { uid }, data }) as unknown as CallableRequest<unknown>;

let db: ReturnType<typeof createFakeFirestore>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db = createFakeFirestore();
  vi.mocked(getDb).mockReturnValue(db.asFirestore());
  db.seed("users/u-bob", {
    email: "bob@example.com",
    displayName: "Bob",
    photoURL: "https://example.com/bob.png",
  });
  db.seed("users/u-carol", {
    email: "carol@example.com",
    displayName: "Carol",
  });
});

describe("findUserByEmail", () => {
  it("answers with the id of the person who signed in with the address, and nothing else", async () => {
    await expect(find(asUser({ email: "bob@example.com" }))).resolves.toEqual({
      id: "u-bob",
    });
  });

  it("finds the address however it was typed", async () => {
    await expect(
      find(asUser({ email: "  Carol@Example.COM " })),
    ).resolves.toEqual({ id: "u-carol" });
  });

  it("answers null when no one has signed in with the address", async () => {
    await expect(
      find(asUser({ email: "nobody@example.com" })),
    ).resolves.toBeNull();
  });

  it("refuses someone signed out", async () => {
    await expect(
      find({ data: { email: "bob@example.com" } } as CallableRequest<unknown>),
    ).rejects.toMatchObject({ code: "unauthenticated" });
  });

  it("refuses a request without an address", async () => {
    for (const data of [
      undefined,
      {},
      { email: "" },
      { email: "   " },
      { email: 42 },
    ]) {
      await expect(find(asUser(data))).rejects.toMatchObject({
        code: "invalid-argument",
      });
    }
    await expect(
      find(asUser({ email: `${"a".repeat(250)}@example.com` })),
    ).rejects.toMatchObject({ code: "invalid-argument" });
  });

  it("limits how many addresses one person can try, whatever they find", async () => {
    for (let i = 0; i < LOOKUP_LIMIT.limit; i++) {
      await find(asUser({ email: `guess-${i}@example.com` }));
    }
    await expect(
      find(asUser({ email: "bob@example.com" })),
    ).rejects.toMatchObject({ code: "resource-exhausted" });

    // Someone else has lookups of their own.
    await expect(
      find(asUser({ email: "bob@example.com" }, "u-dave")),
    ).resolves.toEqual({ id: "u-bob" });

    // And the first person has theirs back once the window has passed.
    vi.setSystemTime(NOW + LOOKUP_LIMIT.windowMs);
    await expect(find(asUser({ email: "bob@example.com" }))).resolves.toEqual({
      id: "u-bob",
    });
  });
});
