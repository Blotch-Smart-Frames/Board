import { logger } from "firebase-functions/v2";
import {
  onCall,
  HttpsError,
  type CallableRequest,
} from "firebase-functions/v2/https";
import { z } from "zod";
import type { RoomsBookingResult } from "@blotch/model";
import { getDb } from "../firebase";
import { RoomsError } from "../rooms/errors";
import {
  cancelBooking,
  checkInBooking,
  createBooking,
  endBooking,
  extendBooking,
  type BookingDeps,
  type UserActor,
} from "../rooms/booking-service";

const id = z.string().min(1).max(128);
const time = z.number().int();

const requestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    officeId: id,
    roomId: id,
    title: z.string().max(500),
    start: time,
    end: time,
  }),
  z.object({ action: z.literal("cancel"), officeId: id, bookingId: id }),
  z.object({ action: z.literal("extend"), officeId: id, bookingId: id, end: time }),
  z.object({ action: z.literal("end"), officeId: id, bookingId: id }),
  z.object({ action: z.literal("checkIn"), officeId: id, bookingId: id }),
]);

function resolveDeps(deps?: Partial<BookingDeps>): BookingDeps {
  return { db: deps?.db ?? getDb(), now: deps?.now ?? Date.now };
}

function actorOf(request: CallableRequest<unknown>): UserActor {
  const auth = request.auth;
  if (!auth?.uid) throw new HttpsError("unauthenticated", "Sign in required.");
  const token = auth.token as { name?: unknown; email?: unknown };
  const email = typeof token.email === "string" ? token.email : null;
  const name = typeof token.name === "string" && token.name ? token.name : (email ?? "Board user");
  return { kind: "user", uid: auth.uid, name, email };
}

/**
 * Books, cancels, extends, ends early and checks in to meeting rooms. Every
 * booking change goes through here, never straight to Firestore, so clashes
 * are checked in a transaction.
 */
export async function runRoomsBooking(
  request: CallableRequest<unknown>,
  deps?: Partial<BookingDeps>,
): Promise<RoomsBookingResult> {
  const actor = actorOf(request);
  const parsed = requestSchema.safeParse(request.data);
  if (!parsed.success) {
    throw new HttpsError("invalid-argument", "That booking request isn't valid.");
  }
  const input = parsed.data;
  const resolved = resolveDeps(deps);

  try {
    let bookingId: string;
    switch (input.action) {
      case "create":
        bookingId = await createBooking(resolved, actor, input);
        break;
      case "cancel":
        bookingId = await cancelBooking(resolved, actor, input);
        break;
      case "extend":
        bookingId = await extendBooking(resolved, actor, input);
        break;
      case "end":
        bookingId = await endBooking(resolved, actor, input);
        break;
      case "checkIn":
        bookingId = await checkInBooking(resolved, actor, input);
        break;
    }
    logger.info("Room booking changed", {
      action: input.action,
      officeId: input.officeId,
      bookingId,
    });
    return { bookingId };
  } catch (error) {
    if (error instanceof RoomsError) throw new HttpsError(error.code, error.message);
    throw error;
  }
}

export const roomsBooking = onCall({ region: "us-central1" }, (request) =>
  runRoomsBooking(request),
);
