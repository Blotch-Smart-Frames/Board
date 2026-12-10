import {
  FieldValue,
  Timestamp,
  type DocumentReference,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import {
  MAX_ACTION_ITEMS,
  MAX_BOOKING_MINUTES,
  type ActionItemsInput,
  type AgendaInput,
  type MeetingActionItem,
  type OfficeRole,
} from "@blotch/model";
import { RoomsError } from "./errors";
import { createActionItemTasks, removeActionItemTasks, resolveAgenda } from "./meeting-tasks";
import {
  bookingsRef,
  requireMembership,
  roomRef,
  type BookingDoc,
  type RoomDoc,
} from "./room-data";

/** Someone signed in to Board. */
export type UserActor = {
  kind: "user";
  uid: string;
  name: string;
  email: string | null;
};

export type BookingDeps = {
  db: Firestore;
  now: () => number;
};

export const MINUTE = 60_000;
export const MAX_BOOKING_MS = MAX_BOOKING_MINUTES * MINUTE;
/** A new booking may start a little in the past, to allow "from now" and clock drift. */
const START_GRACE_MS = 5 * MINUTE;
const MAX_ADVANCE_MS = 366 * 24 * 60 * MINUTE;
const MAX_TITLE_LENGTH = 120;
const MAX_ACTION_ITEM_LENGTH = 500;

export type CreateBookingInput = {
  officeId: string;
  roomId: string;
  title: string;
  start: number;
  end: number;
  agenda?: AgendaInput | null;
};

export type BookingRef = { officeId: string; bookingId: string };

/** Times are whole epoch milliseconds; callers check that with their schemas. */
function validateSpan(start: number, end: number, now: number): void {
  if (end <= start) {
    throw new RoomsError("invalid-argument", "A booking must end after it starts.");
  }
  if (end - start > MAX_BOOKING_MS) {
    throw new RoomsError(
      "invalid-argument",
      `A booking can be at most ${MAX_BOOKING_MINUTES / 60} hours long.`,
    );
  }
  if (start < now - START_GRACE_MS) {
    throw new RoomsError("invalid-argument", "A booking can't start in the past.");
  }
  if (start > now + MAX_ADVANCE_MS) {
    throw new RoomsError("invalid-argument", "Rooms can be booked up to a year ahead.");
  }
}

/**
 * Whether another confirmed booking holds the room for any of [start, end).
 * Reads inside the transaction, so two people can't book the same slot.
 */
export async function hasClash(
  tx: Transaction,
  db: Firestore,
  officeId: string,
  roomId: string,
  start: number,
  end: number,
  ignoreBookingId?: string,
): Promise<boolean> {
  const snapshot = await tx.get(
    bookingsRef(db, officeId)
      .where("roomId", "==", roomId)
      .where("start", ">=", Timestamp.fromMillis(start - MAX_BOOKING_MS))
      .where("start", "<", Timestamp.fromMillis(end)),
  );
  return snapshot.docs.some((doc) => {
    const booking = doc.data() as BookingDoc;
    return (
      doc.id !== ignoreBookingId &&
      booking.status === "confirmed" &&
      booking.end.toMillis() > start
    );
  });
}

export const clash = () =>
  new RoomsError("failed-precondition", "The room is already booked for part of that time.");

export async function readRoom(tx: Transaction, ref: DocumentReference): Promise<RoomDoc> {
  const room = (await tx.get(ref)).data() as RoomDoc | undefined;
  if (!room) throw new RoomsError("not-found", "Room not found.");
  return room;
}

/** Counts a change to the room's bookings, so displays know to refresh. */
export function touchRoom(tx: Transaction, ref: DocumentReference): void {
  tx.update(ref, { bookingSeq: FieldValue.increment(1) });
}

function cleanTitle(title: string): string {
  const trimmed = title.trim();
  if (trimmed.length > MAX_TITLE_LENGTH) {
    throw new RoomsError(
      "invalid-argument",
      `Keep the title under ${MAX_TITLE_LENGTH} characters.`,
    );
  }
  return trimmed;
}

/** Books a room and resolves with the new booking's id. */
export async function createBooking(
  deps: BookingDeps,
  actor: UserActor,
  input: CreateBookingInput,
): Promise<string> {
  const { db } = deps;
  const now = deps.now();
  validateSpan(input.start, input.end, now);
  const title = cleanTitle(input.title);
  await requireMembership(db, input.officeId, actor.uid);
  const agenda = input.agenda ? await resolveAgenda(db, actor.uid, input.agenda) : null;

  const room = roomRef(db, input.officeId, input.roomId);
  const booking = bookingsRef(db, input.officeId).doc();
  await db.runTransaction(async (tx) => {
    const { checkIn } = await readRoom(tx, room);
    if (await hasClash(tx, db, input.officeId, input.roomId, input.start, input.end)) {
      throw clash();
    }
    const deadline = Math.min(input.start + checkIn.releaseAfterMinutes * MINUTE, input.end);
    touchRoom(tx, room);
    tx.create(booking, {
      roomId: input.roomId,
      title,
      organizer: { uid: actor.uid, name: actor.name, email: actor.email },
      start: Timestamp.fromMillis(input.start),
      end: Timestamp.fromMillis(input.end),
      status: "confirmed",
      source: "board",
      checkInDeadline: checkIn.required ? Timestamp.fromMillis(deadline) : null,
      checkedInAt: null,
      endedAt: null,
      ...(agenda && { agenda }),
      createdBy: actor.uid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  return booking.id;
}

type Change = {
  tx: Transaction;
  booking: BookingDoc;
  bookingId: string;
  room: RoomDoc;
  role: OfficeRole;
  now: number;
};

/**
 * Loads a confirmed booking and its room in a transaction, lets `decide`
 * check the change and return the fields to write, then writes them.
 */
async function changeBooking(
  deps: BookingDeps,
  actor: UserActor,
  { officeId, bookingId }: BookingRef,
  decide: (change: Change) => Promise<Record<string, unknown>> | Record<string, unknown>,
): Promise<string> {
  const { db } = deps;
  const { role } = await requireMembership(db, officeId, actor.uid);
  const ref = bookingsRef(db, officeId).doc(bookingId);
  await db.runTransaction(async (tx) => {
    const booking = (await tx.get(ref)).data() as BookingDoc | undefined;
    if (!booking) throw new RoomsError("not-found", "Booking not found.");
    if (booking.status !== "confirmed") {
      throw new RoomsError("failed-precondition", `This booking was already ${booking.status}.`);
    }
    const room = roomRef(db, officeId, booking.roomId);
    const update = await decide({
      tx,
      booking,
      bookingId,
      room: await readRoom(tx, room),
      role,
      now: deps.now(),
    });
    touchRoom(tx, room);
    tx.update(ref, { ...update, updatedAt: FieldValue.serverTimestamp() });
  });
  return bookingId;
}

/** Organizers and office admins can change a booking; other members can't. */
/**
 * Room managers set up rooms but don't moderate other people's bookings, so
 * only the owner and admins can change a booking they didn't make.
 */
function requireOrganizerOrAdmin(actor: UserActor, { booking, role }: Change): void {
  const runsOffice = role === "owner" || role === "admin";
  if (!runsOffice && booking.organizer.uid !== actor.uid) {
    throw new RoomsError(
      "permission-denied",
      "Only the person who booked the room, or an office admin, can change this booking.",
    );
  }
}

/**
 * A meeting synced from Google Calendar is moved or called off there: Board
 * would only be overruled by the next sync.
 */
function requireBoardBooking({ booking }: Change): void {
  if (booking.source === "google") {
    throw new RoomsError(
      "failed-precondition",
      "This meeting comes from Google Calendar. Change it there.",
    );
  }
}

/** Calls off a booking that hasn't started. */
export function cancelBooking(deps: BookingDeps, actor: UserActor, ref: BookingRef) {
  return changeBooking(deps, actor, ref, (change) => {
    requireOrganizerOrAdmin(actor, change);
    requireBoardBooking(change);
    if (change.booking.start.toMillis() <= change.now) {
      throw new RoomsError("failed-precondition", "This meeting has started. End it instead.");
    }
    return { status: "cancelled", endedAt: Timestamp.fromMillis(change.now) };
  });
}

/** Ends a meeting that's on now, freeing the room. */
export function endBooking(deps: BookingDeps, actor: UserActor, ref: BookingRef) {
  return changeBooking(deps, actor, ref, (change) => {
    requireOrganizerOrAdmin(actor, change);
    const { booking, now } = change;
    if (booking.start.toMillis() > now) {
      throw new RoomsError("failed-precondition", "This meeting hasn't started. Cancel it instead.");
    }
    if (booking.end.toMillis() <= now) {
      throw new RoomsError("failed-precondition", "This meeting is already over.");
    }
    const ended = Timestamp.fromMillis(now);
    return { status: "ended", end: ended, endedAt: ended, checkInDeadline: null };
  });
}

/** Moves a booking's end later, if the room is free until then. */
export function extendBooking(
  deps: BookingDeps,
  actor: UserActor,
  ref: BookingRef & { end: number },
) {
  return changeBooking(deps, actor, ref, async (change) => {
    requireOrganizerOrAdmin(actor, change);
    requireBoardBooking(change);
    const { booking, room, now, tx } = change;
    const start = booking.start.toMillis();
    const end = booking.end.toMillis();
    if (ref.end <= end) {
      throw new RoomsError("invalid-argument", "The new end must be later than the current one.");
    }
    if (end <= now) {
      throw new RoomsError("failed-precondition", "This meeting is already over.");
    }
    if (ref.end - start > MAX_BOOKING_MS) {
      throw new RoomsError(
        "invalid-argument",
        `A booking can be at most ${MAX_BOOKING_MINUTES / 60} hours long.`,
      );
    }
    if (await hasClash(tx, deps.db, ref.officeId, booking.roomId, end, ref.end, ref.bookingId)) {
      throw clash();
    }
    // A booking shorter than the check-in grace has its deadline cut to its end. That
    // deadline moves with the end, as for a new booking this long, or the room would be
    // given back at the old end. A deadline that wasn't cut stays where it is.
    const cut = booking.checkInDeadline?.toMillis() === end;
    const deadline = Math.min(start + room.checkIn.releaseAfterMinutes * MINUTE, ref.end);
    return {
      end: Timestamp.fromMillis(ref.end),
      ...(cut && { checkInDeadline: Timestamp.fromMillis(deadline) }),
    };
  });
}

export type UpdateBookingInput = BookingRef & { start: number; end: number; title?: string };

/**
 * Moves a booking, changes how long it is, or renames it. A meeting that's
 * on now keeps its start: only its end can move, as with extending it.
 */
export function updateBooking(deps: BookingDeps, actor: UserActor, input: UpdateBookingInput) {
  const title = input.title === undefined ? undefined : cleanTitle(input.title);
  return changeBooking(deps, actor, input, async (change) => {
    requireOrganizerOrAdmin(actor, change);
    requireBoardBooking(change);
    const { booking, room, now, tx } = change;
    const start = booking.start.toMillis();
    const end = booking.end.toMillis();
    if (end <= now) {
      throw new RoomsError("failed-precondition", "This meeting is already over.");
    }
    if (start <= now) {
      if (input.start !== start) {
        throw new RoomsError(
          "failed-precondition",
          "This meeting has started, so only its end can move.",
        );
      }
      if (input.end <= now) {
        throw new RoomsError("invalid-argument", "To finish the meeting now, end it instead.");
      }
      if (input.end - start > MAX_BOOKING_MS) {
        throw new RoomsError(
          "invalid-argument",
          `A booking can be at most ${MAX_BOOKING_MINUTES / 60} hours long.`,
        );
      }
    } else {
      validateSpan(input.start, input.end, now);
    }
    if (
      await hasClash(tx, deps.db, input.officeId, booking.roomId, input.start, input.end, input.bookingId)
    ) {
      throw clash();
    }
    return {
      start: Timestamp.fromMillis(input.start),
      end: Timestamp.fromMillis(input.end),
      ...(title !== undefined && { title }),
      ...(booking.checkInDeadline && {
        checkInDeadline: Timestamp.fromMillis(
          movedDeadline(booking.checkInDeadline.toMillis(), { start, end }, input, room),
        ),
      }),
    };
  });
}

/**
 * Where a check-in deadline goes when its booking moves. One the old end cut
 * short is worked out again, as for a new booking; any other moves with the
 * start, keeping the grace the room gave when it was booked. Never after the end.
 */
function movedDeadline(
  deadline: number,
  from: { start: number; end: number },
  to: { start: number; end: number },
  room: RoomDoc,
): number {
  const moved =
    deadline === from.end
      ? to.start + room.checkIn.releaseAfterMinutes * MINUTE
      : deadline + (to.start - from.start);
  return Math.min(moved, to.end);
}

/** Confirms someone is in the room, so it isn't released. Any member can. */
export function checkInBooking(deps: BookingDeps, actor: UserActor, ref: BookingRef) {
  return changeBooking(deps, actor, ref, ({ booking, room, now }) => {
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

/**
 * Sets the Board tasks a meeting is about, or clears them with null. Board
 * keeps the agenda for meetings from Google Calendar too: it never goes there.
 */
export async function setAgenda(
  deps: BookingDeps,
  actor: UserActor,
  ref: BookingRef & { agenda: AgendaInput | null },
): Promise<string> {
  await requireMembership(deps.db, ref.officeId, actor.uid);
  const agenda = ref.agenda ? await resolveAgenda(deps.db, actor.uid, ref.agenda) : null;
  return changeBooking(deps, actor, ref, (change) => {
    requireOrganizerOrAdmin(actor, change);
    if (change.booking.end.toMillis() <= change.now) {
      throw new RoomsError("failed-precondition", "This meeting is already over.");
    }
    return { agenda };
  });
}

/**
 * Adds a meeting's action items to a board as new tasks, and lists them on
 * the booking. Anyone in the office who can open the board can, during or
 * after the meeting as well as before.
 */
export async function captureActionItems(
  deps: BookingDeps,
  actor: UserActor,
  ref: BookingRef & ActionItemsInput,
): Promise<MeetingActionItem[]> {
  const { db } = deps;
  const titles = ref.titles.map((title) => title.trim()).filter(Boolean);
  if (titles.length === 0) {
    throw new RoomsError("invalid-argument", "Add at least one action item.");
  }
  if (titles.some((title) => title.length > MAX_ACTION_ITEM_LENGTH)) {
    throw new RoomsError(
      "invalid-argument",
      `Keep each action item under ${MAX_ACTION_ITEM_LENGTH} characters.`,
    );
  }
  await requireMembership(db, ref.officeId, actor.uid);

  const bookingRef = bookingsRef(db, ref.officeId).doc(ref.bookingId);
  const booking = (await bookingRef.get()).data() as BookingDoc | undefined;
  if (!booking) throw new RoomsError("not-found", "Booking not found.");
  if (booking.status === "cancelled" || booking.status === "released") {
    throw new RoomsError("failed-precondition", `This booking was ${booking.status}.`);
  }
  const room = (await roomRef(db, ref.officeId, booking.roomId).get()).data() as RoomDoc | undefined;
  if (!room) throw new RoomsError("not-found", "Room not found.");
  const existing = booking.actionItems?.length ?? 0;
  if (existing + titles.length > MAX_ACTION_ITEMS) throw tooManyActionItems(existing);
  const boardId = ref.boardId ?? booking.agenda?.boardId;
  if (!boardId) {
    throw new RoomsError("invalid-argument", "Pick a board to add the action items to.");
  }

  const items = await createActionItemTasks(db, actor.uid, {
    boardId,
    list: ref.list,
    titles,
    meeting: { title: booking.title, roomName: room.name },
  });
  // Checked again as the items are recorded: two captures that both read the
  // meeting with room for one more would otherwise both fit. A capture that
  // can't be recorded, because it lost that race or for any other reason,
  // takes its new tasks away again.
  let full: number | null;
  try {
    full = await db.runTransaction(async (tx) => {
      const latest = (await tx.get(bookingRef)).data() as BookingDoc | undefined;
      const count = latest?.actionItems?.length ?? 0;
      if (count + items.length > MAX_ACTION_ITEMS) return count;
      tx.update(bookingRef, {
        actionItems: FieldValue.arrayUnion(...items),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return null;
    });
  } catch (error) {
    await removeActionItemTasks(db, items);
    throw error;
  }
  if (full !== null) {
    await removeActionItemTasks(db, items);
    throw tooManyActionItems(full);
  }
  return items;
}

function tooManyActionItems(existing: number): RoomsError {
  return new RoomsError(
    "invalid-argument",
    `A meeting can have at most ${MAX_ACTION_ITEMS} action items, and this one has ${existing}.`,
  );
}
