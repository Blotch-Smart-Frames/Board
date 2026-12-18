import {
  FieldValue,
  Timestamp,
  type DocumentReference,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import {
  MAX_ACTION_ITEMS,
  MAX_BOOKING_ATTENDEES,
  MAX_BOOKING_DESCRIPTION_LENGTH,
  MAX_BOOKING_MINUTES,
  MAX_TASK_TITLE_LENGTH,
  type ActionItemsInput,
  type AgendaInput,
  type AttendeeInput,
  type BookingAttendee,
  type MeetingActionItem,
  type OrgPermission,
  type User,
} from "@blotch/model";
import { orgMembersAmong } from "../util/org-access";
import { RoomsError } from "./errors";
import { createActionItemTasks, removeActionItemTasks, resolveAgenda } from "./meeting-tasks";
import {
  bookingsRef,
  requireMembership,
  requirePermission,
  roomRef,
  type BookingDoc,
  type OfficeDoc,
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

export type CreateBookingInput = {
  officeId: string;
  roomId: string;
  title: string;
  start: number;
  end: number;
  /** Markdown. */
  description?: string;
  attendees?: AttendeeInput[];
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

function cleanDescription(description: string): string {
  const trimmed = description.trim();
  if (trimmed.length > MAX_BOOKING_DESCRIPTION_LENGTH) {
    throw new RoomsError(
      "invalid-argument",
      `Keep the description under ${MAX_BOOKING_DESCRIPTION_LENGTH.toLocaleString("en-US")} characters.`,
    );
  }
  return trimmed;
}

/** Firestore's limit on the values of one `in` query. */
const IN_QUERY_LIMIT = 30;
/** Something, an @, something, a dot, something: enough to catch a typo, as Board's other email fields do. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 254;

type Picked = { kind: "member"; uid: string } | { kind: "email"; email: string };

/**
 * The people asked to a meeting, as the booking keeps them. People in the
 * office's organization come with the name and address on their profile,
 * whether they were picked by id or typed in by address; anyone else is a
 * guest from outside it, known by the address alone. Each person once, in the
 * order given. Only people in the organization can be picked by id, so ids
 * can't be used to learn the names of people outside it.
 */
export async function resolveAttendees(
  db: Firestore,
  office: Pick<OfficeDoc, "orgId">,
  inputs: readonly AttendeeInput[],
): Promise<BookingAttendee[]> {
  if (inputs.length > MAX_BOOKING_ATTENDEES) {
    throw new RoomsError(
      "invalid-argument",
      `A meeting can have at most ${MAX_BOOKING_ATTENDEES} attendees.`,
    );
  }
  const picked = inputs.map((input): Picked =>
    "uid" in input
      ? { kind: "member", uid: input.uid }
      : { kind: "email", email: input.email.trim().toLowerCase() },
  );
  for (const person of picked) {
    if (person.kind === "email" && (person.email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(person.email))) {
      throw new RoomsError("invalid-argument", `"${person.email}" isn't an email address.`);
    }
  }
  const pickedIds = [...new Set(picked.flatMap((person) => (person.kind === "member" ? [person.uid] : [])))];
  const pickedMembers = await orgMembersAmong(db, office.orgId, pickedIds);
  if (pickedMembers.size < pickedIds.length) {
    throw new RoomsError(
      "invalid-argument",
      "Only people in the organization can be picked by name. Add anyone else by email.",
    );
  }

  const users = db.collection("users");
  const profiles = new Map<string, Partial<User>>();
  if (pickedIds.length > 0) {
    for (const snapshot of await db.getAll(...pickedIds.map((uid) => users.doc(uid)))) {
      profiles.set(snapshot.id, (snapshot.data() as Partial<User> | undefined) ?? {});
    }
  }
  // Profiles keep addresses in lower case, so a typed address finds its member.
  const memberByEmail = new Map<string, string>();
  const emails = [...new Set(picked.flatMap((person) => (person.kind === "email" ? [person.email] : [])))];
  for (let i = 0; i < emails.length; i += IN_QUERY_LIMIT) {
    const found = await users.where("email", "in", emails.slice(i, i + IN_QUERY_LIMIT)).get();
    const members = await orgMembersAmong(db, office.orgId, found.docs.map((doc) => doc.id));
    for (const doc of found.docs) {
      if (!members.has(doc.id)) continue;
      // Found by its address, so it has one.
      const profile = doc.data() as Partial<User> & { email: string };
      profiles.set(doc.id, profile);
      memberByEmail.set(profile.email, doc.id);
    }
  }

  const seen = new Set<string>();
  const attendees: BookingAttendee[] = [];
  for (const person of picked) {
    const uid = person.kind === "member" ? person.uid : memberByEmail.get(person.email);
    if (uid === undefined) {
      const { email } = person as { email: string };
      if (seen.has(`email:${email}`)) continue;
      seen.add(`email:${email}`);
      attendees.push({ uid: null, name: email, email });
      continue;
    }
    if (seen.has(uid)) continue;
    seen.add(uid);
    // Every member picked by id has an entry, if only an empty one, and every member found by address.
    const profile = profiles.get(uid)!;
    const email = profile.email || null;
    if (email) seen.add(`email:${email}`);
    attendees.push({ uid, name: profile.displayName || email || "Board user", email });
  }
  return attendees;
}

/**
 * Asking someone from outside the organization to a meeting takes a role
 * that may add people from outside. Guests already asked can stay.
 */
function requireGuestsAllowed(
  permissions: ReadonlySet<OrgPermission>,
  attendees: readonly BookingAttendee[],
  asked: readonly BookingAttendee[] = [],
): void {
  const askedGuests = new Set(asked.flatMap((person) => (person.uid === null ? [person.email] : [])));
  if (attendees.some((person) => person.uid === null && !askedGuests.has(person.email))) {
    requirePermission(
      permissions,
      "people.addExternal",
      "Your role can't ask people from outside the organization to meetings.",
    );
  }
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
  const description = cleanDescription(input.description ?? "");
  const { office, permissions } = await requireMembership(db, input.officeId, actor.uid);
  requirePermission(permissions, "rooms.book", "Your role in the organization can't book rooms.");
  const agenda = input.agenda ? await resolveAgenda(db, actor.uid, input.agenda) : null;
  const attendees = input.attendees ? await resolveAttendees(db, office, input.attendees) : [];
  requireGuestsAllowed(permissions, attendees);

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
      ...(description && { description }),
      organizer: { uid: actor.uid, name: actor.name, email: actor.email },
      ...(attendees.length > 0 && { attendees }),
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
  /** What the person changing it may do in the office's organization. */
  permissions: ReadonlySet<OrgPermission>;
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
  const { permissions } = await requireMembership(db, officeId, actor.uid);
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
      permissions,
      now: deps.now(),
    });
    touchRoom(tx, room);
    tx.update(ref, { ...update, updatedAt: FieldValue.serverTimestamp() });
  });
  return bookingId;
}

/**
 * Whoever booked the room can change the booking. Anyone else needs a role
 * that manages everyone's bookings: setting up rooms isn't enough.
 */
function requireOrganizerOrAdmin(actor: UserActor, { booking, permissions }: Change): void {
  if (booking.organizer.uid !== actor.uid && !permissions.has("bookings.manage")) {
    throw new RoomsError(
      "permission-denied",
      "Only the person who booked the room, or someone whose role manages everyone's bookings, can change this booking.",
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

export type UpdateBookingInput = BookingRef & {
  start: number;
  end: number;
  title?: string;
  /** Markdown. */
  description?: string;
  attendees?: AttendeeInput[];
};

/**
 * Moves a booking, changes how long it is, or renames it, describes it again
 * or changes who's asked; details left out stay as they were. A meeting
 * that's on now keeps its start: only its end can move, as with extending it.
 */
export async function updateBooking(deps: BookingDeps, actor: UserActor, input: UpdateBookingInput) {
  const title = input.title === undefined ? undefined : cleanTitle(input.title);
  const description = input.description === undefined ? undefined : cleanDescription(input.description);
  let attendees: BookingAttendee[] | undefined;
  if (input.attendees !== undefined) {
    const { office } = await requireMembership(deps.db, input.officeId, actor.uid);
    attendees = await resolveAttendees(deps.db, office, input.attendees);
  }
  return changeBooking(deps, actor, input, async (change) => {
    requireOrganizerOrAdmin(actor, change);
    requireBoardBooking(change);
    const { booking, room, now, tx } = change;
    if (attendees !== undefined) requireGuestsAllowed(change.permissions, attendees, booking.attendees);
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
      ...(description !== undefined && { description }),
      ...(attendees !== undefined && { attendees }),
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
 * the booking. Anyone in the office's organization who can open the board can, during or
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
  if (titles.some((title) => title.length > MAX_TASK_TITLE_LENGTH)) {
    throw new RoomsError(
      "invalid-argument",
      `Keep each action item to ${MAX_TASK_TITLE_LENGTH} characters: it becomes a task's title.`,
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
