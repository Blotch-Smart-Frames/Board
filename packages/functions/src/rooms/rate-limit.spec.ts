import { describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));

import { createFakeFirestore } from "../testing/fake-firestore";
import { consumeRateLimit, createMemoryRateLimiter, createRecentKeys } from "./rate-limit";

const LIMIT = { limit: 2, windowMs: 1000 };

describe("consumeRateLimit", () => {
  it("allows the limit in each window, shared through Firestore", async () => {
    const db = createFakeFirestore();
    const consume = (now: number, key = "k") => consumeRateLimit(db.asFirestore(), key, LIMIT, now);

    expect(await consume(0)).toBe(true);
    expect(await consume(500)).toBe(true);
    expect(await consume(999)).toBe(false);
    expect(await consume(999, "other")).toBe(true);
    expect(await consume(1000)).toBe(true);

    const [path] = db.list("rateLimits");
    expect(path).not.toContain("k");
    expect(db.read(path as string)).toMatchObject({ count: 1, windowStart: 1000 });
  });
});

describe("createMemoryRateLimiter", () => {
  it("allows the limit in each window, per key", () => {
    const allow = createMemoryRateLimiter(LIMIT);
    expect([allow("k", 0), allow("k", 1), allow("k", 2), allow("j", 2)]).toEqual([true, true, false, true]);
    expect(allow("k", 1000)).toBe(true);
  });

  it("keeps live windows when it sweeps out stale ones", () => {
    const allow = createMemoryRateLimiter({ limit: 1, windowMs: 1000 }, 3);
    allow("a", 0);
    allow("b", 0);
    expect(allow("live", 500)).toBe(true);
    // Full, so a new window sweeps out the two that ended at 1000.
    expect(allow("fresh", 1200)).toBe(true);
    expect(allow("live", 1200)).toBe(false);
  });

  it("drops a flood of new keys in one window, but keeps the keys that are spent", () => {
    const allow = createMemoryRateLimiter({ limit: 2, windowMs: 1000 }, 3);
    allow("spent", 0);
    allow("spent", 0);
    expect(allow("spent", 0)).toBe(false);
    for (const key of ["b", "c"]) allow(key, 0);

    expect(allow("d", 0)).toBe(true);
    expect(allow("spent", 0)).toBe(false);
  });

  it("starts over when every key in the window is spent", () => {
    const allow = createMemoryRateLimiter({ limit: 1, windowMs: 1000 }, 3);
    for (const key of ["a", "b", "c"]) allow(key, 0);
    expect(allow("a", 0)).toBe(false);

    expect(allow("d", 0)).toBe(true);
    expect(allow("a", 0)).toBe(true);
  });
});

describe("createRecentKeys", () => {
  it("remembers keys for a while", () => {
    const recent = createRecentKeys(1000);
    expect(recent.has("a", 0)).toBe(false);
    recent.add("a", 0);
    expect(recent.has("a", 999)).toBe(true);
    expect(recent.has("a", 1000)).toBe(false);
  });

  it("starts over once it holds its fill", () => {
    const recent = createRecentKeys(1000, 2);
    recent.add("a", 0);
    recent.add("b", 0);
    recent.add("c", 0);
    expect(recent.has("a", 0)).toBe(false);
    expect(recent.has("c", 0)).toBe(true);
  });
});
