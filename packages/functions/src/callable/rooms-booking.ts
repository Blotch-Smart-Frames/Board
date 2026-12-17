import { logger } from "firebase-functions/v2";
import {
  onCall,
  HttpsError,
  type CallableRequest,
} from "firebase-functions/v2/https";
import { z } from "zod";
import {
  MAX_ACTION_ITEMS,
  MAX_AGENDA_TASKS,
  MAX_BOOKING_ATTENDEES,
  MAX_BOOKING_DESCRIPTION_LENGTH,
  type RoomsBookingResult,
} from "@blotch/model";
import { getDb } from "../firebase";
import { RoomsError } from "../rooms/errors";
import {
  cancelBooking,
  captureActionItems,
  checkInBooking,
  createBooking,
  endBooking,
  extendBooking,
  setAgenda,
  updateBooking,
  type BookingDeps,
  type UserActor,
} from "../rooms/booking-service";

const id = z.string().min(1).max(128);
const time = z.number().int();
const agenda = z.object({
  boardId: id,
  // The service gives a friendlier message past the real limit.
  taskIds: z.array(id).max(MAX_AGENDA_TASKS * 5),
  showOnDisplay: z.boolean(),
});
// The service gives friendlier messages past the real limits.
const description = z.string().max(MAX_BOOKING_DESCRIPTION_LENGTH * 2);
const attendees = z
  .array(z.union([z.object({ uid: id }), z.object({ email: z.string().min(1).max(500) })]))
  .max(MAX_BOOKING_ATTENDEES * 2);

const requestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    officeId: id,
    roomId: id,
    title: z.string().max(500),
    start: time,
    end: time,
    description: description.optional(),
    attendees: attendees.optional(),
  }),
  z.object({ action: z.literal("cancel"), officeId: id, bookingId: id }),
  z.object({ action: z.literal("extend"), officeId: id, bookingId: id, end: time }),
  z.object({
    action: z.literal("update"),
    officeId: id,
    bookingId: id,
    start: time,
    end: time,
    title: z.string().max(500).optional(),
    description: description.optional(),
    attendees: attendees.optional(),
  }),
  z.object({ action: z.literal("end"), officeId: id, bookingId: id }),
  z.object({ action: z.literal("checkIn"), officeId: id, bookingId: id }),
  z.object({
    action: z.literal("setAgenda"),
    officeId: id,
    bookingId: id,
    agenda: agenda.nullable(),
  }),
  z.object({
    action: z.literal("captureActionItems"),
    officeId: id,
    bookingId: id,
    boardId: id.nullable(),
    list: z.string().min(1).max(500).nullable(),
    titles: z.array(z.string().max(2000)).min(1).max(MAX_ACTION_ITEMS),
  }),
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
 * Books, moves, cancels, extends, ends early and checks in to meeting rooms, and
 * links meetings to Board tasks: an agenda, and action items. Every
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
      case "update":
        bookingId = await updateBooking(resolved, actor, input);
        break;
      case "end":
        bookingId = await endBooking(resolved, actor, input);
        break;
      case "checkIn":
        bookingId = await checkInBooking(resolved, actor, input);
        break;
      case "setAgenda":
        bookingId = await setAgenda(resolved, actor, input);
        break;
      case "captureActionItems":
        await captureActionItems(resolved, actor, input);
        bookingId = input.bookingId;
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
