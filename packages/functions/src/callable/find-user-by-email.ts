import { logger } from "firebase-functions/v2";
import {
  onCall,
  HttpsError,
  type CallableRequest,
} from "firebase-functions/v2/https";
import { z } from "zod";
import type { FindUserByEmailResult } from "@blotch/model";
import { getDb } from "../firebase";
import { consumeRateLimit, type RateLimit } from "../rooms/rate-limit";

const TEN_MINUTES = 10 * 60_000;
/**
 * Lookups by one person. Plenty for sharing boards and inviting a team one
 * address at a time, and too few to try addresses until one turns out to be
 * someone's.
 */
export const LOOKUP_LIMIT: RateLimit = { limit: 30, windowMs: TEN_MINUTES };

// 254 characters is the longest address mail can be delivered to.
const requestSchema = z.object({ email: z.string().trim().min(1).max(254) });

/**
 * Finds the Board user who signed in with an address, so a board can be
 * shared with them or they can be added to an office. The rules let anyone
 * signed in read a profile whose id they know, but not search or list
 * profiles, which would hand out everyone's address, so the search runs here.
 * It answers with the person's id alone, or null when no one has signed in
 * with the address, and only so often per caller.
 */
export async function runFindUserByEmail(
  request: CallableRequest<unknown>,
): Promise<FindUserByEmailResult> {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Sign in required.");

  const parsed = requestSchema.safeParse(request.data);
  if (!parsed.success) {
    throw new HttpsError("invalid-argument", "Enter an email address.");
  }

  const db = getDb();
  const key = `find-user:uid:${uid}`;
  if (!(await consumeRateLimit(db, key, LOOKUP_LIMIT, Date.now()))) {
    throw new HttpsError(
      "resource-exhausted",
      "Too many lookups. Wait a few minutes and try again.",
    );
  }

  // Profiles keep the address in lower case, however it was typed.
  const email = parsed.data.email.toLowerCase();
  const snapshot = await db
    .collection("users")
    .where("email", "==", email)
    .limit(1)
    .get();
  const match = snapshot.docs[0];
  logger.info("User looked up by email", { uid, found: match !== undefined });
  return match ? { id: match.id } : null;
}

export const findUserByEmail = onCall({ region: "us-central1" }, (request) =>
  runFindUserByEmail(request),
);
