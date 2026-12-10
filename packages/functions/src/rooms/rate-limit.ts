import { Timestamp, type Firestore } from "firebase-admin/firestore";
import { hashSecret } from "../oauth/store";

/**
 * `rateLimits/{sha256(key)}`: a fixed-window counter shared by every
 * function instance. Documents expire through a TTL policy on `expiresAt`.
 */
export const RATE_LIMITS = "rateLimits";

type RateLimitDoc = { count: number; windowStart: number; expiresAt: Timestamp };

export type RateLimit = { limit: number; windowMs: number };

/** Counts one use of `key` and says whether it's within the limit. */
export async function consumeRateLimit(
  db: Firestore,
  key: string,
  { limit, windowMs }: RateLimit,
  now: number,
): Promise<boolean> {
  const ref = db.collection(RATE_LIMITS).doc(hashSecret(key));
  return db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data() as RateLimitDoc | undefined;
    if (!current || current.windowStart + windowMs <= now) {
      tx.set(ref, {
        count: 1,
        windowStart: now,
        expiresAt: Timestamp.fromMillis(now + windowMs),
      } satisfies RateLimitDoc);
      return true;
    }
    if (current.count >= limit) return false;
    tx.update(ref, { count: current.count + 1 });
    return true;
  });
}

/**
 * A per-instance fixed-window counter: no Firestore writes, so it suits a
 * frequently polled endpoint whose callers already hold a secret key.
 */
export function createMemoryRateLimiter({ limit, windowMs }: RateLimit, maxKeys = 10_000) {
  const windows = new Map<string, { count: number; windowStart: number }>();
  return (key: string, now: number): boolean => {
    let window = windows.get(key);
    if (!window || window.windowStart + windowMs <= now) {
      // Forget stale windows now and then, so the map can't grow without bound.
      if (windows.size >= maxKeys) {
        for (const [stale, entry] of windows) {
          if (entry.windowStart + windowMs <= now) windows.delete(stale);
        }
        // A flood of made-up keys within one window: drop the keys with requests
        // left rather than refuse new ones, which would lock real displays out.
        // Spent keys stay spent, so a flood can't hand one a fresh window.
        if (windows.size >= maxKeys) {
          for (const [held, entry] of windows) {
            if (entry.count < limit) windows.delete(held);
          }
        }
        // Every key held has used up its window: start over.
        if (windows.size >= maxKeys) windows.clear();
      }
      window = { count: 0, windowStart: now };
      windows.set(key, window);
    }
    window.count += 1;
    return window.count <= limit;
  };
}

/**
 * Remembers keys for `ttlMs`, per instance, to skip repeating a write. Once
 * it holds `maxKeys` it starts over, so it can't grow without bound.
 */
export function createRecentKeys(ttlMs: number, maxKeys = 10_000) {
  const seen = new Map<string, number>();
  return {
    has: (key: string, now: number): boolean => {
      const at = seen.get(key);
      return at !== undefined && at + ttlMs > now;
    },
    add: (key: string, now: number): void => {
      if (seen.size >= maxKeys) seen.clear();
      seen.set(key, now);
    },
  };
}
