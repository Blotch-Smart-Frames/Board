import { randomBytes, randomUUID } from "node:crypto";
import { logger } from "firebase-functions/v2";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import { hashSecret } from "../oauth/store";
import type { RoomRef } from "../rooms/room-task-queue";
import { createCalendarClient } from "./calendar-client";
import { googleAccessToken, type GoogleDeps } from "./oauth";
import { calendarSyncRef, DAY_MS, type CalendarSyncDoc, type WatchChannelRef } from "./sync";

/** Where Google posts a watched calendar's changes, on the `api` function. */
export const GOOGLE_NOTIFY_PATH = "/api/google/calendar/notify";

/**
 * `calendarChannels/{channelId}`: an open push channel, so a notification
 * can be traced to its room and checked. Deleted by TTL on `expiresAt`.
 */
export const CALENDAR_CHANNELS = "calendarChannels";

/** How long Board asks a channel to stay open. Google may close it sooner. */
const CHANNEL_TTL_SECONDS = 7 * 24 * 60 * 60;
/** A channel is replaced once it has less than this left. */
export const RENEW_BEFORE_MS = 2 * DAY_MS;

export type CalendarChannelDoc = RoomRef & {
  calendarId: string;
  /** SHA-256 of the token Google sends with each notification. */
  tokenHash: string;
  resourceId: string;
  expiresAt: Timestamp;
};

export const channelRef = (db: Firestore, channelId: string) =>
  db.collection(CALENDAR_CHANNELS).doc(channelId);

/**
 * Asks Google to tell Board whenever the room's calendar changes, and records
 * the channel in place of `replacing`. If the room moved to another calendar,
 * or its channel changed, while Google opened this one, it closes it again
 * and returns null.
 */
export async function startWatch(
  deps: GoogleDeps,
  room: RoomRef,
  calendarId: string,
  replacing: WatchChannelRef | null = null,
): Promise<WatchChannelRef | null> {
  const id = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const client = createCalendarClient(deps.fetch, await googleAccessToken(deps, room.officeId));
  const { resourceId, expiration } = await client.watchEvents(calendarId, {
    id,
    token,
    address: `${deps.config.appUrl}${GOOGLE_NOTIFY_PATH}`,
    ttlSeconds: CHANNEL_TTL_SECONDS,
  });
  const channel: WatchChannelRef = { id, resourceId, expiration };
  const syncRef = calendarSyncRef(deps.db, room);
  const recorded = await deps.db.runTransaction(async (tx) => {
    const state = (await tx.get(syncRef)).data() as CalendarSyncDoc | undefined;
    if (state?.calendarId !== calendarId || (state.channel?.id ?? null) !== (replacing?.id ?? null)) return false;
    tx.set(channelRef(deps.db, id), {
      officeId: room.officeId,
      roomId: room.roomId,
      calendarId,
      tokenHash: hashSecret(token),
      resourceId,
      expiresAt: Timestamp.fromMillis(expiration + DAY_MS),
    } satisfies CalendarChannelDoc);
    tx.update(syncRef, { channel });
    return true;
  });
  if (recorded) return channel;
  await stopWatch(deps, room.officeId, channel);
  return null;
}

/** Closes a push channel and forgets it. */
export async function stopWatch(deps: GoogleDeps, officeId: string, channel: WatchChannelRef): Promise<void> {
  try {
    const client = createCalendarClient(deps.fetch, await googleAccessToken(deps, officeId));
    await client.stopChannel(channel);
  } catch (error) {
    // It lapses by itself within days, and its notifications are turned away until then.
    logger.warn("Couldn't stop a calendar push channel", { officeId, channelId: channel.id, error });
  }
  await channelRef(deps.db, channel.id).delete();
}

/**
 * Opens a channel for a linked room that has none, or whose channel is
 * about to lapse, then closes the old one. Returns whether it opened one.
 */
export async function renewWatch(deps: GoogleDeps, state: CalendarSyncDoc): Promise<boolean> {
  const old = state.channel;
  if (old && old.expiration - deps.now() > RENEW_BEFORE_MS) return false;
  const opened = await startWatch(deps, { officeId: state.officeId, roomId: state.roomId }, state.calendarId, old);
  // Not recorded: the room changed meanwhile, and whatever changed it saw to the old channel.
  if (!opened) return false;
  if (old) await stopWatch(deps, state.officeId, old);
  return true;
}
