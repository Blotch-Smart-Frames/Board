import {
  FieldValue,
  Timestamp,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import {
  MAX_BOOKING_MINUTES,
  WALK_UP_MINUTES,
  roomStateAt,
  zonedDayBounds,
  type WalkUpBooking,
  type WalkUpStatus,
} from "@blotch/model";
import { RoomsError } from "./errors";
import { verifyDoorToken } from "./door-token";
import {
  MAX_BOOKING_MS,
  MINUTE,
  clash,
  hasClash,
  readRoom,
  touchRoom,
  type UserActor,
} from "./booking-service";
import { toPublicBooking } from "./projection";
import { permissionsIn } from "../util/org-access";
import {
  bookingsRef,
  officeRef,
  roomRef,
  type BookingDoc,
  type OfficeDoc,
  type RoomDoc,
} from "./room-data";

export type WalkUpDeps = {
  db: Firestore;
  now: () => number;
  /** DOOR_TOKEN_SECRET. */
  secret: string;
};

/** A door link: the room and the token from its QR code. */
export type DoorLink = { officeId: string; roomId: string; token: string };

/** Who's at the door: a signed-in Board user, or someone who hasn't signed in. */
export type DoorCaller = { user: UserActor | null };

/** How much "Extend" adds at the door. */
export const DOOR_EXTEND_MINUTES = 15;
export const MAX_WALK_UP_NAME = 40;

type Door = { office: OfficeDoc; room: RoomDoc; now: number };

/** Checks the door link and loads its room. */
async function openDoor(deps: WalkUpDeps, link: DoorLink): Promise<Door> {
  const [office, room] = await Promise.all([
    officeRef(deps.db, link.officeId).get(),
    roomRef(deps.db, link.officeId, link.roomId).get(),
  ]);
  const officeData = office.data() as OfficeDoc | undefined;
  const roomData = room.data() as RoomDoc | undefined;
  if (!officeData || !roomData) {
    throw new RoomsError("not-found", "This link doesn't match a room any more.");
  }
  const now = deps.now();
  const valid = verifyDoorToken(
    {
      secret: deps.secret,
      officeId: link.officeId,
      roomId: link.roomId,
      version: roomData.doorTokenVersion ?? 0,
    },
    link.token,
    now,
  );
  if (!valid) {
    throw new RoomsError(
      "permission-denied",
      "This link has expired. Scan the code at the room again.",
    );
  }
  return { office: officeData, room: roomData, now };
}

/** Throws unless the door link is current for an existing room. */
export async function checkDoorLink(deps: WalkUpDeps, link: DoorLink): Promise<void> {
  await openDoor(deps, link);
}

/** Whether the person at the door signed in with a role that books the office's rooms. */
async function canBookAsMember(db: Firestore, office: OfficeDoc, caller: DoorCaller): Promise<boolean> {
  if (caller.user === null) return false;
  return (await permissionsIn(db, office.orgId, caller.user.uid)).has("rooms.book");
}

/** The room's confirmed bookings still to finish today (and at least the next hour). */
async function remainingBookings(
  db: Firestore,
  link: DoorLink,
  { office, now }: Door,
): Promise<{ id: string; booking: BookingDoc }[]> {
  const until = Math.max(zonedDayBounds(office.timeZone, now).end, now + 60 * MINUTE);
  const snapshot = await bookingsRef(db, link.officeId)
    .where("roomId", "==", link.roomId)
    .where("start", ">=", Timestamp.fromMillis(now - MAX_BOOKING_MS))
    .where("start", "<", Timestamp.fromMillis(until))
    .orderBy("start")
    .get();
  return snapshot.docs
    .map((doc) => ({ id: doc.id, booking: doc.data() as BookingDoc }))
    .filter(({ booking }) => booking.status === "confirmed" && booking.end.toMillis() > now);
}

/** What the walk-up page shows: the room, what's on, and how long you could book it for. */
export async function walkUpStatus(
  deps: WalkUpDeps,
  link: DoorLink,
  caller: DoorCaller,
): Promise<WalkUpStatus> {
  const door = await openDoor(deps, link);
  const { office, room, now } = door;
  const bookings: WalkUpBooking[] = (await remainingBookings(deps.db, link, door)).map(
    ({ id, booking }) => ({
      id,
      ...toPublicBooking(booking, room.privacy),
      walkUp: booking.source === "walk-up",
    }),
  );
  const state = roomStateAt(bookings, now);
  const asMember = await canBookAsMember(deps.db, office, caller);
  const canBook = room.walkUp.enabled && (room.walkUp.anonymous || asMember);
  const freeUntil = state.status === "free" ? (state.until ?? Infinity) : now;
  const opens = room.checkIn.opensMinutesBefore * MINUTE;
  // The same window walkUpCheckIn accepts, for meetings that need checking in.
  const checkIn = bookings.findIndex(
    (booking) =>
      !booking.checkedIn &&
      booking.checkInDeadline !== null &&
      booking.start - opens <= now &&
      booking.checkInDeadline > now,
  );
  return {
    room: {
      name: room.name,
      capacity: room.capacity,
      floor: room.floor,
      timeZone: office.timeZone,
      checkInRequired: room.checkIn.required,
    },
    now,
    bookings,
    status: state.status,
    until: state.until,
    current: state.current ? bookings.indexOf(state.current) : null,
    checkIn: checkIn === -1 ? null : checkIn,
    bookOptions: canBook
      ? WALK_UP_MINUTES.filter(
          (minutes) => minutes <= room.walkUp.maxMinutes && now + minutes * MINUTE <= freeUntil,
        )
      : [],
    signInToBook: room.walkUp.enabled && !room.walkUp.anonymous && !asMember,
  };
}

/** Books the room from now, for someone at the door. */
export async function walkUpBook(
  deps: WalkUpDeps,
  link: DoorLink & { minutes: number; name?: string },
  caller: DoorCaller,
): Promise<string> {
  const { db } = deps;
  const { office, room, now } = await openDoor(deps, link);
  if (!room.walkUp.enabled) {
    throw new RoomsError("failed-precondition", "Booking at the door is turned off for this room.");
  }
  if (!room.walkUp.anonymous && !(await canBookAsMember(db, office, caller))) {
    throw new RoomsError("permission-denied", "Sign in with your Board account to book this room.");
  }
  if (
    !(WALK_UP_MINUTES as readonly number[]).includes(link.minutes) ||
    link.minutes > room.walkUp.maxMinutes
  ) {
    throw new RoomsError(
      "invalid-argument",
      `Book this room for up to ${room.walkUp.maxMinutes} minutes at the door.`,
    );
  }
  const name = (link.name ?? "").trim().slice(0, MAX_WALK_UP_NAME);
  const end = now + link.minutes * MINUTE;
  const ref = roomRef(db, link.officeId, link.roomId);
  const booking = bookingsRef(db, link.officeId).doc();
  await db.runTransaction(async (tx) => {
    await readRoom(tx, ref);
    if (await hasClash(tx, db, link.officeId, link.roomId, now, end)) throw clash();
    touchRoom(tx, ref);
    const user = caller.user;
    tx.create(booking, {
      roomId: link.roomId,
      title: "",
      organizer: user
        ? { uid: user.uid, name: user.name, email: user.email }
        : { uid: null, name: name || "Walk-up booking", email: null },
      start: Timestamp.fromMillis(now),
      end: Timestamp.fromMillis(end),
      status: "confirmed",
      source: "walk-up",
      // Booked in person, so it's already checked in.
      checkInDeadline: null,
      checkedInAt: Timestamp.fromMillis(now),
      endedAt: null,
      createdBy: user?.uid ?? "door",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  return booking.id;
}

type DoorChange = { tx: Transaction; booking: BookingDoc; room: RoomDoc; now: number };

/** Loads one of this room's confirmed bookings, lets `decide` check the change, and writes it. */
async function changeAtDoor(
  deps: WalkUpDeps,
  link: DoorLink & { bookingId: string },
  decide: (change: DoorChange) => Promise<Record<string, unknown>> | Record<string, unknown>,
): Promise<string> {
  const { db } = deps;
  const { now } = await openDoor(deps, link);
  const ref = bookingsRef(db, link.officeId).doc(link.bookingId);
  const room = roomRef(db, link.officeId, link.roomId);
  await db.runTransaction(async (tx) => {
    const booking = (await tx.get(ref)).data() as BookingDoc | undefined;
    if (!booking || booking.roomId !== link.roomId) {
      throw new RoomsError("not-found", "Booking not found.");
    }
    if (booking.status !== "confirmed") {
      throw new RoomsError("failed-precondition", `This booking was already ${booking.status}.`);
    }
    const update = await decide({ tx, booking, room: await readRoom(tx, room), now });
    touchRoom(tx, room);
    tx.update(ref, { ...update, updatedAt: FieldValue.serverTimestamp() });
  });
  return link.bookingId;
}

/** The meeting on now, which only the door may extend or end, and only if booked there. */
function requireCurrentWalkUp({ booking, now }: DoorChange): void {
  if (booking.start.toMillis() > now || booking.end.toMillis() <= now) {
    throw new RoomsError("failed-precondition", "Only the meeting on now can be changed here.");
  }
  if (booking.source !== "walk-up") {
    throw new RoomsError(
      "permission-denied",
      "This meeting was booked in Board. Its organizer can change it there.",
    );
  }
}

/** Confirms someone is in the room. */
export function walkUpCheckIn(deps: WalkUpDeps, link: DoorLink & { bookingId: string }) {
  return changeAtDoor(deps, link, ({ booking, room, now }) => {
    if (booking.checkedInAt) {
      throw new RoomsError("failed-precondition", "Someone has already checked in.");
    }
    if (now < booking.start.toMillis() - room.checkIn.opensMinutesBefore * MINUTE) {
      throw new RoomsError("failed-precondition", "Check-in hasn't opened yet.");
    }
    if (booking.end.toMillis() <= now) {
      throw new RoomsError("failed-precondition", "This meeting is already over.");
    }
    if (booking.checkInDeadline && booking.checkInDeadline.toMillis() <= now) {
      throw new RoomsError(
        "failed-precondition",
        "Too late to check in: the room is being given back.",
      );
    }
    return { checkedInAt: Timestamp.fromMillis(now), checkInDeadline: null };
  });
}

/** Adds {@link DOOR_EXTEND_MINUTES} to a walk-up meeting on now, if the room is free. */
export function walkUpExtend(deps: WalkUpDeps, link: DoorLink & { bookingId: string }) {
  return changeAtDoor(deps, link, async (change) => {
    requireCurrentWalkUp(change);
    const { booking, room, now, tx } = change;
    const end = booking.end.toMillis();
    const newEnd = end + DOOR_EXTEND_MINUTES * MINUTE;
    if (newEnd - now > room.walkUp.maxMinutes * MINUTE) {
      throw new RoomsError(
        "failed-precondition",
        `At the door, a booking can run at most ${room.walkUp.maxMinutes} minutes from now.`,
      );
    }
    // The door's limit counts from now, so extending again and again could pass the longest a
    // booking can be, after which the room's queries no longer see it and the room looks free.
    if (newEnd - booking.start.toMillis() > MAX_BOOKING_MS) {
      throw new RoomsError(
        "invalid-argument",
        `A booking can be at most ${MAX_BOOKING_MINUTES / 60} hours long.`,
      );
    }
    if (await hasClash(tx, deps.db, link.officeId, link.roomId, end, newEnd, link.bookingId)) {
      throw clash();
    }
    return { end: Timestamp.fromMillis(newEnd) };
  });
}

/** Ends a walk-up meeting on now, freeing the room. */
export function walkUpEnd(deps: WalkUpDeps, link: DoorLink & { bookingId: string }) {
  return changeAtDoor(deps, link, (change) => {
    requireCurrentWalkUp(change);
    const ended = Timestamp.fromMillis(change.now);
    return { status: "ended", end: ended, endedAt: ended };
  });
}
