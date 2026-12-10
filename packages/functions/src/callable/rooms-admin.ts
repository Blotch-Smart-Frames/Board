import { logger } from "firebase-functions/v2";
import {
  onCall,
  HttpsError,
  type CallableRequest,
} from "firebase-functions/v2/https";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { z } from "zod";
import {
  canManageOffice,
  canManageRooms,
  type CreateDisplayKeyResult,
  type DoorLinkResult,
  type GoogleCalendarsResult,
  type GoogleConnectResult,
  type RoomsAdminRequest,
} from "@blotch/model";
import { getDb } from "../firebase";
import {
  GOOGLE_OAUTH_CLIENT_SECRET,
  ROOMS_TOKEN_KEY,
  googleOAuthConfig,
  type GoogleOAuthConfig,
} from "../google/config";
import { officeCalendars, startGoogleConnect, type GoogleDeps } from "../google/oauth";
import { disconnectGoogle, linkRoomCalendar, unlinkRoomCalendar } from "../google/room-calendar";
import { APP_URL, createMcpConfig } from "../mcp/config";
import { createDisplayKey, revokeDisplayKey } from "../rooms/display-keys";
import { doorToken } from "../rooms/door-token";
import { RoomsError } from "../rooms/errors";
import { requireMembership, roomRef, type RoomDoc } from "../rooms/room-data";
import { DOOR_TOKEN_SECRET } from "../rooms/secrets";

export type RoomsAdminDeps = {
  db: Firestore;
  now: () => number;
  appUrl: string;
  doorSecret: string;
  fetch: typeof fetch;
  /** Read only for Google actions. */
  google: () => GoogleOAuthConfig;
};

const id = z.string().min(1).max(128);
const room = { officeId: id, roomId: id };
const office = { officeId: id };

const requestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("createDisplayKey"), ...room, label: z.string().trim().min(1).max(60) }),
  z.object({ action: z.literal("revokeDisplayKey"), ...room, keyId: id }),
  z.object({ action: z.literal("getDoorLink"), ...room }),
  z.object({ action: z.literal("rotateDoorLinks"), ...room }),
  z.object({ action: z.literal("startGoogleConnect"), ...office }),
  z.object({ action: z.literal("disconnectGoogle"), ...office }),
  z.object({ action: z.literal("listGoogleCalendars"), ...office }),
  z.object({ action: z.literal("linkCalendar"), ...room, calendarId: z.string().min(1).max(320) }),
  z.object({ action: z.literal("unlinkCalendar"), ...room }),
]);

function resolveDeps(deps?: Partial<RoomsAdminDeps>): RoomsAdminDeps {
  const appUrl = deps?.appUrl ?? createMcpConfig(APP_URL.value()).appUrl;
  return {
    db: deps?.db ?? getDb(),
    now: deps?.now ?? Date.now,
    appUrl,
    doorSecret: deps?.doorSecret ?? DOOR_TOKEN_SECRET.value(),
    fetch: deps?.fetch ?? fetch,
    google: deps?.google ?? (() => googleOAuthConfig(appUrl)),
  };
}

const googleDeps = (deps: RoomsAdminDeps): GoogleDeps => ({
  db: deps.db,
  fetch: deps.fetch,
  now: deps.now,
  config: deps.google(),
});

/** The printed (non-expiring) door link for a room, for a QR code on the door. */
async function printedDoorLink(
  deps: RoomsAdminDeps,
  { officeId, roomId }: { officeId: string; roomId: string },
): Promise<DoorLinkResult> {
  const data = (await roomRef(deps.db, officeId, roomId).get()).data() as RoomDoc | undefined;
  if (!data) throw new RoomsError("not-found", "Room not found.");
  const token = doorToken(
    { secret: deps.doorSecret, officeId, roomId, version: data.doorTokenVersion ?? 0 },
    "printed",
    deps.now(),
  );
  return { url: `${deps.appUrl}/r/${officeId}/${roomId}?t=${token}` };
}

/** Actions on the office's Google account, which only those running the office take. */
const OFFICE_ACTIONS = new Set<RoomsAdminRequest["action"]>(["startGoogleConnect", "disconnectGoogle"]);

/**
 * Office and room settings only the functions can change: door display keys,
 * the room's door links, and the office's Google account and the calendars
 * rooms are linked to. Admins can do all of it; room managers everything but
 * connecting or disconnecting the office's Google account.
 */
export async function runRoomsAdmin(
  request: CallableRequest<unknown>,
  deps?: Partial<RoomsAdminDeps>,
): Promise<
  | CreateDisplayKeyResult
  | DoorLinkResult
  | GoogleConnectResult
  | GoogleCalendarsResult
  | Record<string, never>
> {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Sign in required.");
  const parsed = requestSchema.safeParse(request.data);
  if (!parsed.success) throw new HttpsError("invalid-argument", "That request isn't valid.");
  const input: RoomsAdminRequest = parsed.data;
  const resolved = resolveDeps(deps);

  try {
    const { office } = await requireMembership(resolved.db, input.officeId, uid);
    if (OFFICE_ACTIONS.has(input.action)) {
      if (!canManageOffice(office, uid)) {
        throw new RoomsError("permission-denied", "Only office admins can do that.");
      }
    } else if (!canManageRooms(office, uid)) {
      throw new RoomsError("permission-denied", "Only office admins and room managers can do that.");
    }
    logger.info("Room admin action", {
      action: input.action,
      officeId: input.officeId,
      roomId: "roomId" in input ? input.roomId : undefined,
    });
    switch (input.action) {
      case "createDisplayKey":
        return await createDisplayKey(resolved.db, input, resolved.now());
      case "revokeDisplayKey":
        await revokeDisplayKey(resolved.db, input);
        return {};
      case "getDoorLink":
        return await printedDoorLink(resolved, input);
      case "rotateDoorLinks": {
        // Retires every door link and printed QR code for the room.
        const ref = roomRef(resolved.db, input.officeId, input.roomId);
        if (!(await ref.get()).exists) throw new RoomsError("not-found", "Room not found.");
        await ref.update({ doorTokenVersion: FieldValue.increment(1) });
        return await printedDoorLink(resolved, input);
      }
      case "startGoogleConnect":
        return { url: await startGoogleConnect(googleDeps(resolved), { officeId: input.officeId, uid }) };
      case "disconnectGoogle":
        await disconnectGoogle(googleDeps(resolved), input.officeId);
        return {};
      case "listGoogleCalendars":
        return { calendars: await officeCalendars(googleDeps(resolved), input.officeId) };
      case "linkCalendar":
        await linkRoomCalendar(googleDeps(resolved), input);
        return {};
      case "unlinkCalendar":
        await unlinkRoomCalendar(resolved, input);
        return {};
    }
  } catch (error) {
    if (error instanceof RoomsError) throw new HttpsError(error.code, error.message);
    throw error;
  }
}

export const roomsAdmin = onCall(
  { region: "us-central1", secrets: [DOOR_TOKEN_SECRET, GOOGLE_OAUTH_CLIENT_SECRET, ROOMS_TOKEN_KEY] },
  (request) => runRoomsAdmin(request),
);
