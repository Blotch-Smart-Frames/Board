/**
 * Offices and rooms written straight to the emulator, in the shapes the app writes them, and the
 * room actions only the functions may take (booking, display keys, door links), taken through the
 * callables the app uses.
 */
import { randomUUID } from "node:crypto";

import {
  type CreateDisplayKeyResult,
  DEFAULT_ROOM_CHECK_IN,
  DEFAULT_ROOM_PRIVACY,
  DEFAULT_ROOM_WALK_UP,
  type DoorLinkResult,
  type Office,
  type Room,
  type RoomsAdminRequest,
  type RoomsBookingRequest,
  type RoomsBookingResult,
} from "@blotch/model";
import { type APIRequestContext } from "@playwright/test";
import { generateNKeysBetween } from "fractional-indexing";

import { type TestUser } from "./accounts";
import { deleteDocumentTree, listDocumentIds, seedDocuments } from "./firestore";
import { type SeedData } from "./firestore-value";
import { callFunctionOk } from "./functions";

const newId = (): string => randomUUID().replaceAll("-", "").slice(0, 20);

/**
 * A room to seed: a name, and any setting the test cares about. Everything else takes the value a
 * room the app makes starts with.
 */
export type RoomSeed = { readonly name: string } & Partial<
  Pick<SeedData<Room>, "capacity" | "floor" | "amenities" | "privacy" | "checkIn" | "walkUp">
>;

export type SeededOffice = {
  readonly officeId: string;
  readonly name: string;
  readonly timeZone: string;
  readonly rooms: readonly { readonly roomId: string; readonly name: string }[];
};

/**
 * Writes an office owned by `ownerId`, and its rooms, in one commit.
 *
 * @param members - Everyone else in the office, as joining leaves them. The owner is always one.
 * @param admins - Members who run the office alongside the owner.
 * @param roomManagers - Members who set up rooms without running the office.
 */
export async function seedOffice(
  request: APIRequestContext,
  ownerId: string,
  {
    name = `E2E Office ${newId().slice(0, 6)}`,
    timeZone = "UTC",
    members = [],
    admins = [],
    roomManagers = [],
    rooms = [{ name: "Focus Room" }],
  }: {
    readonly name?: string;
    readonly timeZone?: string;
    readonly members?: readonly string[];
    readonly admins?: readonly string[];
    readonly roomManagers?: readonly string[];
    readonly rooms?: readonly RoomSeed[];
  } = {},
): Promise<SeededOffice> {
  const officeId = newId();
  const now = new Date();
  const office: SeedData<Omit<Office, "id" | "google" | "facilities">> = {
    name,
    timeZone,
    ownerId,
    memberIds: [...new Set([ownerId, ...members, ...admins, ...roomManagers])],
    adminIds: [...admins],
    ...(roomManagers.length > 0 ? { roomManagerIds: [...roomManagers] } : {}),
    createdAt: now,
    updatedAt: now,
  };
  const documents: Record<string, Record<string, unknown>> = {
    [`offices/${officeId}`]: office,
  };

  const orders = generateNKeysBetween(null, null, rooms.length);
  const seededRooms = rooms.map((room, index) => {
    const roomId = newId();
    const data: SeedData<
      Omit<Room, "id" | "displayKeys" | "doorTokenVersion" | "calendar" | "customFacilities">
    > = {
      capacity: 6,
      floor: null,
      amenities: [],
      privacy: DEFAULT_ROOM_PRIVACY,
      checkIn: DEFAULT_ROOM_CHECK_IN,
      walkUp: DEFAULT_ROOM_WALK_UP,
      ...room,
      order: orders[index] as string,
      createdAt: now,
      updatedAt: now,
    };
    documents[`offices/${officeId}/rooms/${roomId}`] = data;
    return { roomId, name: room.name };
  });

  await seedDocuments(request, documents);
  return { officeId, name, timeZone, rooms: seededRooms };
}

/**
 * One room of an office, as the room actions name it.
 */
export type RoomRef = { readonly officeId: string; readonly roomId: string };

/**
 * Books a room as `person`, through the callable the app books with, so the booking is checked
 * and recorded exactly as one made in the app. Times are epoch milliseconds.
 *
 * @returns The booking's id.
 */
export async function bookRoom(
  request: APIRequestContext,
  person: TestUser,
  { officeId, roomId }: RoomRef,
  {
    title = "",
    start,
    end,
  }: { readonly title?: string; readonly start: number; readonly end: number },
): Promise<string> {
  const booking: RoomsBookingRequest = { action: "create", officeId, roomId, title, start, end };
  const { bookingId } = await callFunctionOk<RoomsBookingResult>(
    request,
    "roomsBooking",
    booking,
    person.idToken,
  );
  return bookingId;
}

/**
 * Takes one of the room actions only an office's admins and room managers may, as `person`.
 */
export function roomsAdmin<T>(
  request: APIRequestContext,
  person: TestUser,
  action: RoomsAdminRequest,
): Promise<T> {
  return callFunctionOk<T>(request, "roomsAdmin", action, person.idToken);
}

/**
 * Makes a display key for the room as `admin`, the key a door display reads the room with.
 */
export function createDisplayKey(
  request: APIRequestContext,
  admin: TestUser,
  { officeId, roomId }: RoomRef,
  label = "Blotch frame by the door",
): Promise<CreateDisplayKeyResult> {
  return roomsAdmin<CreateDisplayKeyResult>(request, admin, {
    action: "createDisplayKey",
    officeId,
    roomId,
    label,
  });
}

/**
 * The room's printed door link, the one a QR code stuck on the door carries, as `admin` reads it.
 */
export async function getDoorLink(
  request: APIRequestContext,
  admin: TestUser,
  { officeId, roomId }: RoomRef,
): Promise<string> {
  const { url } = await roomsAdmin<DoorLinkResult>(request, admin, {
    action: "getDoorLink",
    officeId,
    roomId,
  });
  return url;
}

/**
 * The room at `index` in an office {@link seedOffice} wrote, as the room actions name it.
 */
export function roomOf(office: SeededOffice, index = 0): RoomRef {
  const room = office.rooms[index];
  if (!room) throw new Error(`${office.name} has no room at ${index}`);
  return { officeId: office.officeId, roomId: room.roomId };
}

/**
 * Takes a booking action as `person`, through the callable the app uses, such as cancelling,
 * ending or setting an agenda.
 */
export function roomsBooking<T = unknown>(
  request: APIRequestContext,
  person: TestUser,
  action: RoomsBookingRequest,
): Promise<T> {
  return callFunctionOk<T>(request, "roomsBooking", action, person.idToken);
}

/**
 * Gives the walk-up page its allowance back.
 *
 * The functions limit how many calls one address makes to the page in a few minutes, and every
 * test's browser calls from the same address, so the tests that use the page would otherwise share
 * one allowance, which a run in both browsers can use up. This clears every rate-limit counter,
 * which only ever lets more through.
 */
export async function resetRateLimits(request: APIRequestContext): Promise<void> {
  const ids = await listDocumentIds(request, "rateLimits");
  await Promise.all(ids.map((id) => deleteDocumentTree(request, `rateLimits/${id}`)));
}
