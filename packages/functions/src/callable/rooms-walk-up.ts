import { logger } from "firebase-functions/v2";
import {
  onCall,
  HttpsError,
  type CallableRequest,
} from "firebase-functions/v2/https";
import type { Firestore } from "firebase-admin/firestore";
import { z } from "zod";
import type { RoomsBookingResult, RoomsWalkUpRequest, WalkUpStatus } from "@blotch/model";
import { getDb } from "../firebase";
import type { UserActor } from "../rooms/booking-service";
import { RoomsError } from "../rooms/errors";
import { consumeRateLimit, type RateLimit } from "../rooms/rate-limit";
import { DOOR_TOKEN_SECRET } from "../rooms/secrets";
import {
  checkDoorLink,
  walkUpBook,
  walkUpCheckIn,
  walkUpEnd,
  walkUpExtend,
  walkUpStatus,
  type WalkUpDeps,
} from "../rooms/walk-up-service";

const TEN_MINUTES = 10 * 60_000;
/** Changes at one room's door. Generous for real use, tight for someone scripting it. */
export const DOOR_CHANGE_LIMIT: RateLimit = { limit: 20, windowMs: TEN_MINUTES };
/** Anything from one address, the status page included. */
export const ADDRESS_LIMIT: RateLimit = { limit: 120, windowMs: TEN_MINUTES };

const id = z.string().min(1).max(128);
const door = { officeId: id, roomId: id, token: z.string().min(1).max(64) };

const requestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status"), ...door }),
  z.object({
    action: z.literal("book"),
    ...door,
    minutes: z.number().int(),
    name: z.string().max(200).optional(),
  }),
  z.object({ action: z.literal("checkIn"), ...door, bookingId: id }),
  z.object({ action: z.literal("extend"), ...door, bookingId: id }),
  z.object({ action: z.literal("end"), ...door, bookingId: id }),
]);

function resolveDeps(deps?: Partial<WalkUpDeps>): WalkUpDeps {
  return {
    db: deps?.db ?? getDb(),
    now: deps?.now ?? Date.now,
    secret: deps?.secret ?? DOOR_TOKEN_SECRET.value(),
  };
}

function userOf(request: CallableRequest<unknown>): UserActor | null {
  const auth = request.auth;
  if (!auth?.uid) return null;
  const token = auth.token as { name?: unknown; email?: unknown };
  const email = typeof token.email === "string" ? token.email : null;
  const name = typeof token.name === "string" && token.name ? token.name : (email ?? "Board user");
  return { kind: "user", uid: auth.uid, name, email };
}

const tooMany = () =>
  new HttpsError("resource-exhausted", "Too many requests. Wait a few minutes and try again.");

/**
 * The walk-up page behind a room's QR code: see what's on, book the room
 * from now, check in, and extend or end a meeting booked at the door. It
 * works without signing in; the door token in the link is the credential.
 */
export async function runRoomsWalkUp(
  request: CallableRequest<unknown>,
  deps?: Partial<WalkUpDeps>,
): Promise<WalkUpStatus | RoomsBookingResult> {
  const parsed = requestSchema.safeParse(request.data);
  if (!parsed.success) throw new HttpsError("invalid-argument", "That request isn't valid.");
  const input: RoomsWalkUpRequest = parsed.data;
  const resolved = resolveDeps(deps);
  const now = resolved.now();
  const caller = { user: userOf(request) };

  const address = request.rawRequest?.ip ?? "unknown";
  if (!(await consumeRateLimit(resolved.db, `walk-up:ip:${address}`, ADDRESS_LIMIT, now))) {
    throw tooMany();
  }

  try {
    if (input.action !== "status") {
      // The link is checked first, so requests with a made-up token can't use up the
      // room's changes and lock out the people really at its door.
      await checkDoorLink(resolved, input);
      const doorKey = `walk-up:door:${input.officeId}/${input.roomId}`;
      if (!(await consumeRateLimit(resolved.db, doorKey, DOOR_CHANGE_LIMIT, now))) throw tooMany();
    }
    switch (input.action) {
      case "status":
        return await walkUpStatus(resolved, input, caller);
      case "book": {
        const bookingId = await walkUpBook(resolved, input, caller);
        logger.info("Room booked at the door", { officeId: input.officeId, bookingId });
        return { bookingId };
      }
      case "checkIn":
        return { bookingId: await walkUpCheckIn(resolved, input) };
      case "extend":
        return { bookingId: await walkUpExtend(resolved, input) };
      case "end":
        return { bookingId: await walkUpEnd(resolved, input) };
    }
  } catch (error) {
    if (error instanceof RoomsError) throw new HttpsError(error.code, error.message);
    throw error;
  }
}

export const roomsWalkUp = onCall(
  { region: "us-central1", secrets: [DOOR_TOKEN_SECRET] },
  (request) => runRoomsWalkUp(request),
);
