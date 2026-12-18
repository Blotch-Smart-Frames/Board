import type { McpServer } from "@modelcontextprotocol/server";
import { Timestamp } from "firebase-admin/firestore";
import {
  dayKeyAt,
  dayKeyBounds,
  MAX_ACTION_ITEMS,
  MAX_AGENDA_TASKS,
  parseDayKey,
  MAX_FACILITY_LABEL_LENGTH,
  MAX_BOOKING_ATTENDEES,
  MAX_BOOKING_DESCRIPTION_LENGTH,
  MAX_ROOM_CUSTOM_FACILITIES,
  MAX_TASK_TITLE_LENGTH,
  namedFacilities,
  ROOM_AMENITIES,
  roomStateAt,
  zonedParts,
  zonedTimeToUtc,
  type AgendaInput,
  type OfficeFacilities,
  type User,
} from "@blotch/model";
import { z } from "zod";
import { compareOrder } from "../../util/ordering";
import {
  cancelBooking,
  captureActionItems,
  createBooking,
  MAX_BOOKING_MS,
  setAgenda,
  type UserActor,
} from "../../rooms/booking-service";
import {
  bookingsRef,
  officeRef,
  requireMembership,
  type BookingDoc,
  type OfficeDoc,
  type RoomDoc,
} from "../../rooms/room-data";
import { IN_LIMIT, ToolError, loadMyOrganizations } from "../board-data";
import { permissionsIn } from "../../util/org-access";
import { boardUrl } from "../format";
import { READ_ONLY, WRITE, runTool, taskTitleField, type ToolContext } from "./shared";

type OfficeEntry = { id: string; office: OfficeDoc };
type RoomEntry = { id: string; room: RoomDoc };
type BookingEntry = BookingDoc & { id: string };

/** An ISO 8601 date-time. One without an offset (`Z` or ±hh:mm) is the office's local time. */
const DATE_TIME =
  /^(?<date>\d{4}-\d{2}-\d{2})[T ](?<hour>\d{2}):(?<minute>\d{2})(?::(?<second>\d{2})(?:\.(?<fraction>\d+))?)?(?:(?<utc>Z)|(?<sign>[+-])(?<offsetHours>\d{2}):?(?<offsetMinutes>\d{2}))?$/i;

const officeIdField = z
  .string()
  .min(1)
  .describe("Office id, from list_offices. Optional when you belong to one office.");
const roomField = z.string().min(1).describe("Room name or id, from list_rooms or find_free_room.");
const bookingIdField = z
  .string()
  .min(1)
  .describe("Booking id, from get_room_schedule or book_room.");
const taskIdsField = z
  .array(z.string().min(1))
  .max(MAX_AGENDA_TASKS)
  .describe(`Task ids from the board, in the order to discuss them. At most ${MAX_AGENDA_TASKS}.`);
const showOnDisplayField = z
  .boolean()
  .describe(
    "Show the agenda's task titles on the room's door displays, if the room shows meeting titles. Defaults to false.",
  );
const timeField = z
  .string()
  .min(1)
  .describe(
    "An ISO 8601 date-time like 2026-10-20T14:00. Without an offset it's the office's local time.",
  );

/** Reads a tool's time argument, taking a time without an offset as local to `timeZone`. */
function parseTime(value: string, field: string, timeZone: string): number {
  const parts = DATE_TIME.exec(value.trim())?.groups ?? {};
  const read = (part: string) => Number(parts[part] ?? 0);
  const date = parts.date ? parseDayKey(parts.date) : null;
  const [hour, minute, second] = [read("hour"), read("minute"), read("second")] as const;
  // Checked part by part: Date.parse and Date.UTC both roll an impossible date or clock time over,
  // so 31 February would quietly become 3 March.
  if (!date || hour > 23 || minute > 59 || second > 59 || read("offsetHours") > 23 || read("offsetMinutes") > 59) {
    throw new ToolError(`${field} must be a date-time like 2026-10-20T14:00, got "${value}".`);
  }
  // Both conversions below work in whole minutes, so the seconds and their fraction are added after.
  const precision = second * 1000 + Number((parts.fraction ?? "").slice(0, 3).padEnd(3, "0"));
  if (!parts.utc && !parts.sign) return zonedTimeToUtc({ ...date, hour, minute }, timeZone) + precision;
  const offset = (parts.sign === "-" ? -1 : 1) * (read("offsetHours") * 60 + read("offsetMinutes")) * 60_000;
  return Date.UTC(date.year, date.month - 1, date.day, hour, minute) - offset + precision;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DD HH:mm` in the office's time zone. */
function localTime(at: number, timeZone: string): string {
  const { year, month, day, hour, minute } = zonedParts(timeZone, at);
  return `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}`;
}

const iso = (at: number) => new Date(at).toISOString();
const roomUrl = (appUrl: string, officeId: string, roomId: string) => `${appUrl}/rooms/${officeId}/${roomId}`;

/** The names of the office's own facilities a room has, leaving out any the office removed or left unnamed. */
function customFacilityNames(room: RoomDoc, facilities?: OfficeFacilities): string[] {
  const named = namedFacilities(facilities);
  return (room.customFacilities ?? []).flatMap((id) => named[id] ?? []);
}

function summarizeRoom({ id, room }: RoomEntry, facilities?: OfficeFacilities) {
  const custom = customFacilityNames(room, facilities);
  return {
    id,
    name: room.name,
    capacity: room.capacity,
    ...(room.floor && { floor: room.floor }),
    amenities: room.amenities,
    ...(custom.length > 0 && { customFacilities: custom }),
    checkInRequired: room.checkIn.required,
  };
}

/** Whether the room has every one of the office's own facilities named, matched without regard to case. */
function hasCustomFacilities(room: RoomDoc, facilities: OfficeFacilities | undefined, wanted: string[]): boolean {
  const names = new Set(customFacilityNames(room, facilities).map((name) => name.toLowerCase()));
  return wanted.every((name) => names.has(name.toLowerCase()));
}

function summarizeBooking(booking: BookingEntry, timeZone: string, rooms?: RoomEntry[]) {
  const start = booking.start.toMillis();
  const end = booking.end.toMillis();
  const room = rooms?.find(({ id }) => id === booking.roomId);
  return {
    id: booking.id,
    ...(room && { room: room.room.name }),
    title: booking.title || "(no title)",
    ...(booking.description && { description: booking.description }),
    organizer: booking.organizer.name,
    ...(booking.attendees &&
      booking.attendees.length > 0 && {
        attendees: booking.attendees.map(({ uid: attendeeId, name, email }) => ({
          name,
          email,
          ...(attendeeId === null && { external: true }),
        })),
      }),
    start: iso(start),
    end: iso(end),
    local: `${localTime(start, timeZone)} – ${localTime(end, timeZone).slice(11)}`,
    status: booking.status,
    ...(booking.source === "google" && { fromGoogleCalendar: true }),
    ...(booking.checkedInAt && { checkedIn: true }),
    ...(booking.agenda && {
      agenda: {
        boardId: booking.agenda.boardId,
        tasks: booking.agenda.items,
        showOnDisplay: booking.agenda.showOnDisplay,
      },
    }),
    ...(booking.actionItems && booking.actionItems.length > 0 && { actionItems: booking.actionItems }),
  };
}

/** The agenda a tool's arguments ask for, or null for none. */
function agendaFrom(args: { boardId?: string; taskIds?: string[]; showOnDisplay?: boolean }): AgendaInput | null {
  if (!args.boardId) {
    if (args.taskIds?.length) throw new ToolError("taskIds need a boardId: the board the tasks are on.");
    return null;
  }
  return { boardId: args.boardId, taskIds: args.taskIds ?? [], showOnDisplay: args.showOnDisplay ?? false };
}

export function registerRoomTools(server: McpServer, ctx: ToolContext): void {
  const { db, uid, appUrl } = ctx;

  /** The offices of every organization the user is in, by name. */
  async function listOffices(): Promise<OfficeEntry[]> {
    const orgIds = [...(await loadMyOrganizations(db, uid)).keys()];
    const offices: OfficeEntry[] = [];
    for (let i = 0; i < orgIds.length; i += IN_LIMIT) {
      const snapshot = await db
        .collection("offices")
        .where("orgId", "in", orgIds.slice(i, i + IN_LIMIT))
        .get();
      offices.push(...snapshot.docs.map((doc) => ({ id: doc.id, office: doc.data() as OfficeDoc })));
    }
    return offices.sort((a, b) => a.office.name.localeCompare(b.office.name));
  }

  async function officesInScope(officeId: string | undefined): Promise<OfficeEntry[]> {
    if (!officeId) return listOffices();
    const { office } = await requireMembership(db, officeId, uid);
    return [{ id: officeId, office }];
  }

  /** The office a tool acts in: the one named, or the user's only office. */
  async function oneOffice(officeId: string | undefined): Promise<OfficeEntry> {
    const offices = await officesInScope(officeId);
    if (offices.length === 1) return offices[0]!;
    if (offices.length === 0) {
      throw new ToolError(
        "Your organizations have no offices yet. Someone whose role manages offices can create one on Board's Rooms page.",
      );
    }
    const names = offices.map(({ id, office }) => `${office.name} (${id})`).join(", ");
    throw new ToolError(`You can book rooms in several offices, so pass officeId: ${names}.`);
  }

  async function loadRooms(officeId: string): Promise<RoomEntry[]> {
    const snapshot = await officeRef(db, officeId).collection("rooms").get();
    return snapshot.docs
      .map((doc) => ({ id: doc.id, room: doc.data() as RoomDoc }))
      .sort((a, b) => compareOrder(a.room.order, b.room.order) || a.room.name.localeCompare(b.room.name));
  }

  function findRoom(rooms: RoomEntry[], ref: string): RoomEntry {
    const name = ref.trim().toLowerCase();
    const room =
      rooms.find(({ id }) => id === ref) ?? rooms.find(({ room }) => room.name.toLowerCase() === name);
    if (room) return room;
    const names = rooms.map(({ room }) => room.name).join(", ") || "none yet";
    throw new ToolError(`No room called "${ref}" in this office. Its rooms: ${names}.`);
  }

  /** Bookings in an office that overlap [from, to), cancelled ones left out. */
  async function bookingsBetween(officeId: string, from: number, to: number): Promise<BookingEntry[]> {
    const snapshot = await bookingsRef(db, officeId)
      .where("start", ">=", Timestamp.fromMillis(from - MAX_BOOKING_MS))
      .where("start", "<", Timestamp.fromMillis(to))
      .get();
    return snapshot.docs
      .map((doc) => ({ id: doc.id, ...(doc.data() as BookingDoc) }))
      .filter((booking) => booking.status !== "cancelled" && booking.end.toMillis() > from)
      .sort((a, b) => a.start.toMillis() - b.start.toMillis());
  }

  const holdsRoom = (booking: BookingEntry) => booking.status === "confirmed";

  async function actor(): Promise<UserActor> {
    const user = (await db.collection("users").doc(uid).get()).data() as Partial<User> | undefined;
    const email = user?.email || null;
    return { kind: "user", uid, name: user?.displayName || email || "Board user", email };
  }

  server.registerTool(
    "list_offices",
    {
      title: "List offices",
      description:
        "List the offices in the signed-in user's organizations, with their time zones, the organization that runs each, and whether the user's role there lets them book rooms (canBook) and set rooms up (canManageRooms).",
      annotations: READ_ONLY,
    },
    () =>
      runTool("list_offices", async () => {
        const [offices, organizations] = await Promise.all([
          listOffices(),
          loadMyOrganizations(db, uid),
        ]);
        const permissions = new Map(
          await Promise.all(
            [...organizations.keys()].map(async (orgId) => [orgId, await permissionsIn(db, orgId, uid)] as const),
          ),
        );
        return {
          offices: offices.map(({ id, office }) => ({
            id,
            name: office.name,
            organization: organizations.get(office.orgId),
            timeZone: office.timeZone,
            canBook: permissions.get(office.orgId)!.has("rooms.book"),
            canManageRooms: permissions.get(office.orgId)!.has("rooms.manage"),
            googleCalendar: office.google?.status === "connected",
            url: `${appUrl}/rooms/${id}`,
          })),
        };
      }),
  );

  server.registerTool(
    "list_rooms",
    {
      title: "List meeting rooms",
      description:
        "List an office's meeting rooms (or every office's), with their size, equipment, and whether each is free right now. `amenities` are the built-in facilities; `customFacilities` names any the office added itself.",
      inputSchema: z.object({ officeId: officeIdField.optional() }),
      annotations: READ_ONLY,
    },
    (args) =>
      runTool("list_rooms", async () => {
        const now = ctx.now();
        const offices = await officesInScope(args.officeId);
        return {
          offices: await Promise.all(
            offices.map(async ({ id: officeId, office }) => {
              const [rooms, bookings] = await Promise.all([
                loadRooms(officeId),
                bookingsBetween(officeId, now, now + 24 * 60 * 60_000),
              ]);
              return {
                id: officeId,
                name: office.name,
                timeZone: office.timeZone,
                rooms: rooms.map((entry) => {
                  const state = roomStateAt(
                    bookings
                      .filter((booking) => booking.roomId === entry.id && holdsRoom(booking))
                      .map((booking) => ({
                        start: booking.start.toMillis(),
                        end: booking.end.toMillis(),
                        checkInDeadline: booking.checkInDeadline?.toMillis() ?? null,
                        checkedIn: !!booking.checkedInAt,
                      })),
                    now,
                  );
                  return {
                    ...summarizeRoom(entry, office.facilities),
                    status: state.status,
                    ...(state.until !== null && {
                      until: iso(state.until),
                      untilLocal: localTime(state.until, office.timeZone),
                    }),
                    url: roomUrl(appUrl, officeId, entry.id),
                  };
                }),
              };
            }),
          ),
        };
      }),
  );

  server.registerTool(
    "find_free_room",
    {
      title: "Find a free room",
      description:
        "Find meeting rooms free for a whole time slot, optionally with enough seats and the equipment needed, built-in or the office's own. Smallest suitable rooms come first.",
      inputSchema: z.object({
        start: timeField,
        end: timeField,
        capacity: z.number().int().min(1).max(1000).optional().describe("Seats needed."),
        amenities: z
          .array(z.enum(ROOM_AMENITIES))
          .max(ROOM_AMENITIES.length)
          .optional()
          .describe("Built-in equipment the room must have."),
        customFacilities: z
          .array(z.string().trim().min(1).max(MAX_FACILITY_LABEL_LENGTH))
          .max(MAX_ROOM_CUSTOM_FACILITIES)
          .optional()
          .describe(
            "Facilities the office added itself that the room must have, by name as list_rooms gives them under customFacilities, e.g. \"Zoom Room\". Case doesn't matter.",
          ),
        officeId: officeIdField.optional().describe("Office to search. Every office when left out."),
      }),
      annotations: READ_ONLY,
    },
    (args) =>
      runTool("find_free_room", async () => {
        const offices = await officesInScope(args.officeId);
        const found = await Promise.all(
          offices.map(async ({ id: officeId, office }) => {
            const start = parseTime(args.start, "start", office.timeZone);
            const end = parseTime(args.end, "end", office.timeZone);
            if (end <= start) throw new ToolError("end must be after start.");
            const [rooms, bookings] = await Promise.all([
              loadRooms(officeId),
              bookingsBetween(officeId, start, end),
            ]);
            const busy = new Set(bookings.filter(holdsRoom).map((booking) => booking.roomId));
            return rooms
              .filter(
                ({ id, room }) =>
                  !busy.has(id) &&
                  room.capacity >= (args.capacity ?? 0) &&
                  (args.amenities ?? []).every((amenity) => room.amenities.includes(amenity)) &&
                  hasCustomFacilities(room, office.facilities, args.customFacilities ?? []),
              )
              .map((entry) => ({
                ...summarizeRoom(entry, office.facilities),
                officeId,
                office: office.name,
                url: roomUrl(appUrl, officeId, entry.id),
              }));
          }),
        );
        const rooms = found
          .flat()
          .sort((a, b) => a.capacity - b.capacity || a.name.localeCompare(b.name));
        return { count: rooms.length, rooms };
      }),
  );

  server.registerTool(
    "get_room_schedule",
    {
      title: "Room schedule",
      description: "Show a meeting room's bookings for a day, in the office's time zone.",
      inputSchema: z.object({
        officeId: officeIdField.optional(),
        room: roomField,
        date: z
          .string()
          .refine((value) => parseDayKey(value) !== null, "Use a date like 2026-10-20.")
          .optional()
          .describe("The day, as YYYY-MM-DD. Today when left out."),
      }),
      annotations: READ_ONLY,
    },
    (args) =>
      runTool("get_room_schedule", async () => {
        const { id: officeId, office } = await oneOffice(args.officeId);
        const room = findRoom(await loadRooms(officeId), args.room);
        const date = args.date ?? dayKeyAt(office.timeZone, ctx.now());
        const day = dayKeyBounds(date, office.timeZone);
        const bookings = (await bookingsBetween(officeId, day.start, day.end)).filter(
          (booking) => booking.roomId === room.id,
        );
        return {
          room: { ...summarizeRoom(room, office.facilities), url: roomUrl(appUrl, officeId, room.id) },
          date,
          timeZone: office.timeZone,
          bookings: bookings.map((booking) => summarizeBooking(booking, office.timeZone)),
        };
      }),
  );

  server.registerTool(
    "book_room",
    {
      title: "Book a meeting room",
      description:
        "Book a meeting room for the signed-in user. Fails if the room is taken for any of the time. Bookings are up to 12 hours, up to a year ahead. Optionally describe the meeting, list who's coming, and give it an agenda of tasks from one board.",
      inputSchema: z.object({
        officeId: officeIdField.optional(),
        room: roomField,
        start: timeField,
        end: timeField,
        title: z.string().max(120).optional().describe("What the meeting is, shown to the office."),
        description: z
          .string()
          .max(MAX_BOOKING_DESCRIPTION_LENGTH)
          .optional()
          .describe("What the meeting is about, in Markdown: notes, links, a written agenda. Shown to the office."),
        attendees: z
          .array(z.string().min(1).max(254))
          .max(MAX_BOOKING_ATTENDEES)
          .optional()
          .describe(
            "Email addresses of the people coming. People in the office's organization show by name; anyone else is a guest from outside it, which takes a role that may add people from outside. Nobody is sent an invitation.",
          ),
        boardId: z
          .string()
          .min(1)
          .optional()
          .describe("A board whose tasks the meeting is about. Action items go there by default."),
        taskIds: taskIdsField.optional(),
        showAgendaOnDisplay: showOnDisplayField.optional(),
      }),
      annotations: WRITE,
    },
    (args) =>
      runTool("book_room", async () => {
        const { id: officeId, office } = await oneOffice(args.officeId);
        const rooms = await loadRooms(officeId);
        const room = findRoom(rooms, args.room);
        const start = parseTime(args.start, "start", office.timeZone);
        const end = parseTime(args.end, "end", office.timeZone);
        const agenda = agendaFrom({ ...args, showOnDisplay: args.showAgendaOnDisplay });
        const bookingId = await createBooking({ db, now: ctx.now }, await actor(), {
          officeId,
          roomId: room.id,
          title: args.title ?? "",
          start,
          end,
          ...(args.description !== undefined && { description: args.description }),
          ...(args.attendees && { attendees: args.attendees.map((email) => ({ email })) }),
          agenda,
        });
        const booking = (await bookingsRef(db, officeId).doc(bookingId).get()).data() as BookingDoc;
        return {
          booking: summarizeBooking({ id: bookingId, ...booking }, office.timeZone, rooms),
          officeId,
          url: roomUrl(appUrl, officeId, room.id),
        };
      }),
  );

  server.registerTool(
    "cancel_booking",
    {
      title: "Cancel a room booking",
      description:
        "Cancel a meeting room booking that hasn't started. Only the person who booked it, or someone whose role manages everyone's bookings, can. Meetings from Google Calendar are cancelled there.",
      inputSchema: z.object({
        officeId: officeIdField.optional(),
        bookingId: bookingIdField,
      }),
      annotations: { ...WRITE, destructiveHint: true },
    },
    (args) =>
      runTool("cancel_booking", async () => {
        const { id: officeId, office } = await oneOffice(args.officeId);
        await cancelBooking({ db, now: ctx.now }, await actor(), { officeId, bookingId: args.bookingId });
        const [booking, rooms] = await Promise.all([
          bookingsRef(db, officeId).doc(args.bookingId).get(),
          loadRooms(officeId),
        ]);
        return {
          cancelled: summarizeBooking(
            { id: args.bookingId, ...(booking.data() as BookingDoc) },
            office.timeZone,
            rooms,
          ),
        };
      }),
  );

  /** A booking after a change, as tools report it. */
  async function bookingAfter(officeId: string, bookingId: string, timeZone: string) {
    const [booking, rooms] = await Promise.all([
      bookingsRef(db, officeId).doc(bookingId).get(),
      loadRooms(officeId),
    ]);
    return summarizeBooking({ id: bookingId, ...(booking.data() as BookingDoc) }, timeZone, rooms);
  }

  server.registerTool(
    "set_meeting_agenda",
    {
      title: "Set a meeting's agenda",
      description:
        "Set the Board tasks a booked meeting is about, replacing any agenda it has, or clear it by leaving out boardId. Only the person who booked it, or someone whose role manages everyone's bookings, can, before the meeting ends. Everyone in the office's organization can see the agenda's task titles.",
      inputSchema: z.object({
        officeId: officeIdField.optional(),
        bookingId: bookingIdField,
        boardId: z.string().min(1).optional().describe("The board the tasks are on. Leave out to clear the agenda."),
        taskIds: taskIdsField.optional(),
        showOnDisplay: showOnDisplayField.optional(),
      }),
      annotations: WRITE,
    },
    (args) =>
      runTool("set_meeting_agenda", async () => {
        const { id: officeId, office } = await oneOffice(args.officeId);
        const agenda = agendaFrom(args);
        await setAgenda({ db, now: ctx.now }, await actor(), { officeId, bookingId: args.bookingId, agenda });
        return { booking: await bookingAfter(officeId, args.bookingId, office.timeZone) };
      }),
  );

  server.registerTool(
    "add_meeting_action_items",
    {
      title: "Add a meeting's action items",
      description:
        "Add action items from a meeting to a board as new tasks, at the bottom of a list, and list them on the booking. Works before, during and after the meeting. Non-archival lists hold at most 20 active tasks.",
      inputSchema: z.object({
        officeId: officeIdField.optional(),
        bookingId: bookingIdField,
        items: z
          .array(taskTitleField)
          .min(1)
          .max(MAX_ACTION_ITEMS)
          .describe(`One task title per action item, each at most ${MAX_TASK_TITLE_LENGTH} characters.`),
        boardId: z
          .string()
          .min(1)
          .optional()
          .describe("Board to add them to. Defaults to the board of the meeting's agenda."),
        list: z.string().min(1).optional().describe("List name or id. Defaults to the board's first list that isn't an archive."),
      }),
      annotations: WRITE,
    },
    (args) =>
      runTool("add_meeting_action_items", async () => {
        const { id: officeId } = await oneOffice(args.officeId);
        const added = await captureActionItems({ db, now: ctx.now }, await actor(), {
          officeId,
          bookingId: args.bookingId,
          boardId: args.boardId ?? null,
          list: args.list ?? null,
          titles: args.items,
        });
        const boardId = added[0]!.boardId;
        return { added, boardId, url: boardUrl(appUrl, boardId) };
      }),
  );
}
