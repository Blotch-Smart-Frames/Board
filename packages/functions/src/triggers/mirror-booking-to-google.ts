import { logger } from "firebase-functions/v2";
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { GOOGLE_OAUTH_CLIENT_SECRET, ROOMS_TOKEN_KEY } from "../google/config";
import { resolveGoogleDeps } from "../google/deps";
import { mirrorBooking } from "../google/mirror";
import type { GoogleDeps } from "../google/oauth";
import type { BookingDoc } from "../rooms/room-data";

type BookingParams = { officeId: string; bookingId: string };

/** Copies a booking change to Google. A failure waits for the room's next sync. */
export async function runMirrorBooking(
  params: BookingParams,
  before: BookingDoc | undefined,
  after: BookingDoc | undefined,
  deps?: Partial<GoogleDeps>,
): Promise<void> {
  const booking = { officeId: params.officeId, bookingId: params.bookingId };
  try {
    const outcome = await mirrorBooking(resolveGoogleDeps(deps), booking, before, after);
    if (outcome) logger.info("Booking copied to Google", { ...booking, outcome });
  } catch (error) {
    logger.warn("Couldn't copy a booking change to Google", { ...booking, error });
  }
}

/** Puts bookings made in Board on the room's Google calendar, and keeps them up to date there. */
export const mirrorBookingToGoogle = onDocumentWritten(
  {
    document: "offices/{officeId}/bookings/{bookingId}",
    region: "us-central1",
    secrets: [GOOGLE_OAUTH_CLIENT_SECRET, ROOMS_TOKEN_KEY],
  },
  (event) =>
    runMirrorBooking(
      event.params,
      event.data?.before.data() as BookingDoc | undefined,
      event.data?.after.data() as BookingDoc | undefined,
    ),
);
