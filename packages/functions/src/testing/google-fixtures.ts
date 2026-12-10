import { randomBytes } from "node:crypto";
import type { RoomCalendarLink } from "@blotch/model";
import type { GoogleOAuthConfig } from "../google/config";
import { GOOGLE_CONNECTIONS, type GoogleDeps } from "../google/oauth";
import { encryptToken } from "../google/token-crypto";
import type { BookingDoc } from "../rooms/room-data";
import type { FakeGoogleCalendar } from "./fake-google-calendar";
import { Timestamp, type createFakeFirestore } from "./fake-firestore";

type FakeDb = ReturnType<typeof createFakeFirestore>;

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
/** Tuesday 13 October 2026, 10:00 in London. */
export const NOW = Date.UTC(2026, 9, 13, 9);
export const CALENDAR_ID = "c_1@resource.calendar.google.com";
export const TOKEN_KEY = randomBytes(32).toString("base64");
export const GOOGLE_CONFIG: GoogleOAuthConfig = {
  clientId: "client",
  clientSecret: "secret",
  tokenKey: TOKEN_KEY,
  appUrl: "https://board.test",
};

export const writableCalendar: RoomCalendarLink = { id: CALENDAR_ID, name: "Boardroom (8)", access: "writer" };

/** Office `o1` in London, connected to Google, with room `r1` linked to `calendar`. */
export function seedGoogleOffice(
  db: FakeDb,
  { calendar = writableCalendar as RoomCalendarLink | null, checkIn = false, status = "connected" } = {},
) {
  db.seed("offices/o1", {
    name: "HQ",
    timeZone: "Europe/London",
    google: { email: "rooms@example.com", status },
  });
  db.seed("offices/o1/rooms/r1", {
    name: "Boardroom",
    calendar,
    checkIn: { required: checkIn, releaseAfterMinutes: 10, opensMinutesBefore: 5 },
    bookingSeq: 0,
  });
  db.seed(`${GOOGLE_CONNECTIONS}/o1`, {
    officeId: "o1",
    email: "rooms@example.com",
    refreshToken: encryptToken("rt", TOKEN_KEY, `${GOOGLE_CONNECTIONS}/o1`),
  });
}

export function googleDeps(db: FakeDb, google: FakeGoogleCalendar, now: () => number = () => NOW): GoogleDeps {
  return { db: db.asFirestore(), fetch: google.fetch as typeof fetch, now, config: GOOGLE_CONFIG };
}

const at = (ms: number) => Timestamp.fromMillis(ms) as unknown as BookingDoc["start"];

/** A Board booking in room `r1`, an hour from now unless told otherwise. */
export function bookingDoc(
  fields: Partial<Omit<BookingDoc, "start" | "end" | "updatedAt">> & { start?: number; end?: number; updatedAt?: number } = {},
): BookingDoc {
  const { start = NOW + HOUR, end = NOW + 2 * HOUR, updatedAt = NOW - HOUR, ...rest } = fields;
  return {
    roomId: "r1",
    title: "Planning",
    organizer: { uid: "ada", name: "Ada", email: "ada@example.com" },
    status: "confirmed",
    source: "board",
    checkInDeadline: null,
    checkedInAt: null,
    endedAt: null,
    createdBy: "ada",
    createdAt: at(NOW - HOUR),
    ...rest,
    start: at(start),
    end: at(end),
    updatedAt: at(updatedAt),
  };
}
