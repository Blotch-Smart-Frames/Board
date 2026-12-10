import { logger } from "firebase-functions/v2";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import { DEMO_DISPLAY_KEY, type RoomApiError } from "@blotch/model";
import type { GoogleOAuthConfig } from "../google/config";
import { completeGoogleConnect, GOOGLE_CALLBACK_PATH } from "../google/oauth";
import { channelRef, GOOGLE_NOTIFY_PATH, type CalendarChannelDoc } from "../google/watch";
import { secretMatches } from "../oauth/store";
import { MAX_BOOKING_MS } from "../rooms/booking-service";
import { resolveDisplayKey, ROOM_KEYS } from "../rooms/display-keys";
import { doorToken } from "../rooms/door-token";
import { registerFrameHook } from "../rooms/frame-hooks";
import { DEFAULT_FRAME_HOOK_HOSTS, parseHookUrl } from "../rooms/hook-url";
import { demoDisplayPayload, displayWindow, toDisplayPayload } from "../rooms/projection";
import { createMemoryRateLimiter, createRecentKeys } from "../rooms/rate-limit";
import type { EnqueueSync } from "../rooms/room-task-queue";
import {
  bookingsRef,
  officeRef,
  roomRef,
  type BookingDoc,
  type OfficeDoc,
  type RoomDoc,
} from "../rooms/room-data";

export type ApiAppDeps = {
  db: Firestore;
  /** Origin of the web app, for the walk-up links in payloads. */
  appUrl: string;
  /** DOOR_TOKEN_SECRET. */
  doorSecret: string;
  /** Hosts whose push addresses displays may register (FRAME_HOOK_HOSTS). */
  hookHosts?: readonly string[];
  /** For finishing Google sign-ins. Without it, the callback isn't served. */
  google?: GoogleOAuthConfig;
  /** For Google's calendar change notifications. Without it, they aren't served. */
  enqueueSync?: EnqueueSync;
  fetch?: typeof fetch;
  now?: () => number;
};

export type ApiApp = (request: Request) => Promise<Response>;

export const DISPLAY_PATH = "/api/v1/rooms/display";
const HOUR = 60 * 60_000;
/** Don't write `lastUsedAt` on every poll. */
const LAST_USED_RESOLUTION_MS = 5 * 60_000;
/** A display's push address is recorded again at most this often, per instance. */
const HOOK_REFRESH_MS = 60 * 60_000;
/** Board's channel ids are UUIDs. */
const CHANNEL_ID = /^[0-9a-f-]{36}$/;
/** Per display key, per instance. A display polls every few minutes at most. */
const DISPLAY_LIMIT = { limit: 60, windowMs: 60_000 };

/**
 * Displays call from widget renderers and browsers on other origins, with
 * the key in a header rather than a cookie, so any origin may call.
 * `x-blotch-hook-url` is how a Blotch frame says where to push updates.
 */
const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "authorization, if-none-match, x-blotch-hook-url",
  "access-control-expose-headers": "etag",
  "access-control-max-age": "86400",
};

function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...CORS_HEADERS, ...headers },
  });
}

/**
 * Failures carry their reason in the body as well as the status, because a
 * Blotch widget's fetch can't see the status code.
 */
function apiError(status: number, code: RoomApiError["error"]["code"], message: string): Response {
  return json({ error: { code, message } } satisfies RoomApiError, status, {
    "cache-control": "no-store",
  });
}

const invalidKey = () =>
  apiError(
    401,
    "invalid_key",
    "Display key not recognized. Create a new one in the room's settings in Board.",
  );

function bearerKey(request: Request): string | null {
  // Keys are 47 characters; anything much longer isn't one.
  const match = /^Bearer\s+(\S{1,128})$/i.exec(request.headers.get("authorization") ?? "");
  return match ? (match[1] as string) : null;
}

/**
 * Whether an `If-None-Match` header names `etag`. For a GET, RFC 9110 has
 * entity-tags compared weakly, sent as a list, and `*` match anything.
 */
function ifNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  const opaque = (tag: string) => tag.replace(/^W\//, "");
  // Picked out rather than split on commas, which may sit inside a tag's quotes.
  const tags = header.match(/(?:W\/)?"[^"]*"/g) ?? [];
  return tags.some((tag) => opaque(tag) === opaque(etag));
}

/**
 * The `api` function's HTTP surface, as a web-standard handler:
 *
 * - `GET /api/v1/rooms/display`: a room's schedule for a door display, read
 *   with the room's display key as a Bearer token.
 * - `GET /api/google/oauth/callback`: where Google returns an admin who
 *   connected an office's Google account. Sends them back to the office.
 */
export function createApiApp(deps: ApiAppDeps): ApiApp {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  const hookHosts = deps.hookHosts ?? DEFAULT_FRAME_HOOK_HOSTS;
  const allowDisplayRequest = createMemoryRateLimiter(DISPLAY_LIMIT);
  /** Push addresses recorded lately, so polls don't write each time. */
  const hooksSeen = createRecentKeys(HOOK_REFRESH_MS);

  /**
   * Records the push address a display sent in `x-blotch-hook-url`, so the
   * room's changes reach it straight away. A bad address is ignored: the
   * display still gets its schedule, and fetches on its own timer.
   */
  async function rememberHook(request: Request, room: { officeId: string; roomId: string }, at: number) {
    const raw = request.headers.get("x-blotch-hook-url");
    const url = raw ? parseHookUrl(raw, hookHosts) : null;
    if (!url) return;
    const seenKey = `${room.officeId}/${room.roomId}|${url}`;
    if (hooksSeen.has(seenKey, at)) return;
    try {
      // A full room isn't remembered, so the display tries again on its next fetch,
      // when another display may have gone.
      if (await registerFrameHook(db, room, url, at)) hooksSeen.add(seenKey, at);
      else logger.warn("Room has too many displays to push to", room);
    } catch (error) {
      logger.warn("Couldn't record a display's push address", { ...room, error });
    }
  }

  async function display(request: Request): Promise<Response> {
    const key = bearerKey(request);
    if (!key) return invalidKey();
    const at = now();
    if (!allowDisplayRequest(key, at)) {
      return apiError(429, "rate_limited", "Too many requests. Poll less often.");
    }
    if (key === DEMO_DISPLAY_KEY) {
      return json(demoDisplayPayload(deps.appUrl, at), 200, { "cache-control": "private, max-age=30" });
    }

    const resolved = await resolveDisplayKey(db, key);
    if (!resolved) return invalidKey();
    const { officeId, roomId, lastUsedAt } = resolved.data;
    const [officeSnap, roomSnap] = await Promise.all([
      officeRef(db, officeId).get(),
      roomRef(db, officeId, roomId).get(),
    ]);
    const office = officeSnap.data() as OfficeDoc | undefined;
    const room = roomSnap.data() as RoomDoc | undefined;
    if (!office || !room) return apiError(404, "not_found", "This room no longer exists.");

    if (!lastUsedAt || lastUsedAt.toMillis() + LAST_USED_RESOLUTION_MS <= at) {
      await db
        .collection(ROOM_KEYS)
        .doc(resolved.id)
        .update({ lastUsedAt: Timestamp.fromMillis(at) })
        .catch((error: unknown) => logger.warn("Couldn't record display key use", { error }));
    }

    await rememberHook(request, { officeId, roomId }, at);

    // Changes whenever a booking, the room or the office does, when the room's door links are
    // replaced (only doorTokenVersion changes then), and each hour as the window moves.
    const etag = `W/"${room.bookingSeq ?? 0}-${room.updatedAt.toMillis()}-${office.updatedAt.toMillis()}-${room.doorTokenVersion ?? 0}-${Math.floor(at / HOUR)}"`;
    const cacheHeaders = { etag, "cache-control": "private, max-age=30" };
    if (ifNoneMatch(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers: { ...CORS_HEADERS, ...cacheHeaders } });
    }

    const window = displayWindow(office.timeZone, at);
    const snapshot = await bookingsRef(db, officeId)
      .where("roomId", "==", roomId)
      .where("start", ">=", Timestamp.fromMillis(window.start - MAX_BOOKING_MS))
      .where("start", "<", Timestamp.fromMillis(window.end))
      .orderBy("start")
      .get();
    const bookings = snapshot.docs
      .map((doc) => doc.data() as BookingDoc)
      .filter((booking) => booking.status === "confirmed" && booking.end.toMillis() > window.start);
    const token = doorToken(
      { secret: deps.doorSecret, officeId, roomId, version: room.doorTokenVersion ?? 0 },
      "daily",
      at,
    );
    const payload = toDisplayPayload({
      office,
      room,
      bookings,
      actionUrl: `${deps.appUrl}/r/${officeId}/${roomId}?t=${token}`,
      now: at,
    });
    return json(payload, 200, cacheHeaders);
  }

  /** Back to the web app, saying how the sign-in went. The code and state go no further. */
  async function googleCallback(request: Request, google: GoogleOAuthConfig): Promise<Response> {
    let path = "/rooms";
    let outcome = "error";
    try {
      const result = await completeGoogleConnect(
        { db, fetch: deps.fetch ?? fetch, now, config: google },
        new URL(request.url).searchParams,
      );
      if (result.officeId) path = `/rooms/${result.officeId}`;
      outcome = result.outcome;
    } catch (error) {
      logger.error("Couldn't finish connecting a Google account", { error });
    }
    return new Response(null, {
      status: 303,
      headers: {
        location: `${deps.appUrl}${path}?google=${outcome}`,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    });
  }

  /**
   * Google saying a watched calendar changed. The notification only names
   * the channel, so it's checked against the channel's token and resource,
   * then a sync of the room is queued; repeats within seconds share one.
   */
  async function calendarNotify(request: Request, enqueueSync: EnqueueSync): Promise<Response> {
    const channelId = request.headers.get("x-goog-channel-id") ?? "";
    const channel = CHANNEL_ID.test(channelId)
      ? ((await channelRef(db, channelId).get()).data() as CalendarChannelDoc | undefined)
      : undefined;
    const token = request.headers.get("x-goog-channel-token") ?? "";
    if (
      !channel ||
      channel.resourceId !== request.headers.get("x-goog-resource-id") ||
      !secretMatches(token, channel.tokenHash)
    ) {
      return new Response(null, { status: 404 });
    }
    // The first message only says the channel is open.
    if (request.headers.get("x-goog-resource-state") !== "sync") {
      await enqueueSync({ officeId: channel.officeId, roomId: channel.roomId }, now());
    }
    return new Response(null, { status: 204 });
  }

  return async (request) => {
    const { pathname } = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    try {
      if (pathname === DISPLAY_PATH && request.method === "GET") return await display(request);
      if (pathname === GOOGLE_CALLBACK_PATH && request.method === "GET" && deps.google) {
        return await googleCallback(request, deps.google);
      }
      if (pathname === GOOGLE_NOTIFY_PATH && request.method === "POST" && deps.enqueueSync) {
        return await calendarNotify(request, deps.enqueueSync);
      }
      return apiError(404, "not_found", "No such endpoint.");
    } catch (error) {
      logger.error("API request failed", { pathname, error });
      return apiError(500, "server_error", "Something went wrong. Try again shortly.");
    }
  };
}
