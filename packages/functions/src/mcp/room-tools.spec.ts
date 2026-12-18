import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../firebase", () => ({ getDb: vi.fn(), getBucket: vi.fn() }));

import { Timestamp } from "../testing/fake-firestore";
import {
  ALICE,
  BOB,
  CAROL,
  NOW,
  callTool,
  config,
  errorText,
  seedAccessToken,
  seedWorkspace,
} from "../testing/mcp-fixtures";
import { ORG_ID, seedOrganization, setRole } from "../testing/org-fixtures";
import { createClientResolver } from "../oauth/clients";
import { createTokenVerifier } from "../oauth/verifier";
import { createMcpApp, type McpApp } from "./app";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAN = "u-dan";

let db: ReturnType<typeof seedWorkspace>;
let app: McpApp;

const call = (uid: string, name: string, args: Record<string, unknown> = {}) =>
  callTool(app, seedAccessToken(db, uid), name, args);
const result = async (uid: string, name: string, args: Record<string, unknown> = {}) => {
  const response = await call(uid, name, args);
  if (response.isError) throw new Error(errorText(response));
  return response.structuredContent as Record<string, any>;
};
const at = (ms: number) => Timestamp.fromMillis(ms);

function room(name: string, order: string, fields: Record<string, unknown> = {}) {
  return {
    name,
    capacity: 4,
    floor: null,
    amenities: [],
    order,
    privacy: "organizer",
    checkIn: { required: false, releaseAfterMinutes: 10, opensMinutesBefore: 5 },
    walkUp: { enabled: true, anonymous: false, maxMinutes: 60 },
    bookingSeq: 0,
    ...fields,
  };
}

function booking(office: string, id: string, roomId: string, start: number, end: number, fields: Record<string, unknown> = {}) {
  db.seed(`offices/${office}/bookings/${id}`, {
    roomId,
    title: "",
    organizer: { uid: BOB, name: "Bob Brown", email: "bob@example.com" },
    start: at(start),
    end: at(end),
    status: "confirmed",
    source: "board",
    checkInDeadline: null,
    checkedInAt: null,
    endedAt: null,
    createdBy: BOB,
    createdAt: at(NOW - HOUR),
    updatedAt: at(NOW - HOUR),
    ...fields,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db = seedWorkspace();
  // 10:00 in London.
  // Acme runs HQ; Bob's Globe runs the Annex. Alice is in both, Dan in Acme, Carol in neither.
  seedOrganization(db, { [ALICE]: "owner", [BOB]: "member", [DAN]: "member" });
  seedOrganization(db, { [BOB]: "owner", [ALICE]: "member" }, { orgId: "globe" });
  db.seed("organizations/globe", { name: "Globe", ownerId: BOB });
  db.seed("offices/hq", {
    name: "HQ",
    orgId: ORG_ID,
    timeZone: "Europe/London",
    google: { email: "rooms@example.com", status: "connected" },
  });
  db.seed("offices/hq/rooms/boardroom", room("Boardroom", "a", { capacity: 8, floor: "2nd floor", amenities: ["display", "video-call"] }));
  db.seed("offices/hq/rooms/huddle", room("Huddle", "b"));
  db.seed("offices/hq/rooms/booth", room("Phone booth", "c", { capacity: 1, amenities: ["phone"] }));
  db.seed("offices/annex", { name: "Annex", orgId: "globe", timeZone: "America/New_York" });
  db.seed("offices/annex/rooms/loft", room("Loft", "a", { capacity: 12, amenities: ["whiteboard"] }));

  booking("hq", "review", "boardroom", NOW - 30 * MINUTE, NOW + 90 * MINUTE, { title: "Design review" });
  booking("hq", "standup", "huddle", NOW + 2 * HOUR, NOW + 3 * HOUR, { title: "Standup" });
  booking("hq", "called-off", "huddle", NOW - 30 * MINUTE, NOW + 30 * MINUTE, { status: "cancelled" });
  booking("hq", "call", "booth", NOW - 5 * MINUTE, NOW + 30 * MINUTE, { checkInDeadline: at(NOW + 5 * MINUTE) });

  app = createMcpApp({
    db: db.asFirestore(),
    config,
    resolveClient: createClientResolver({ db: db.asFirestore() }),
    verifier: createTokenVerifier(db.asFirestore()),
    deleteStoragePaths: vi.fn(async () => {}),
    now: () => NOW,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("list_offices", () => {
  it("lists the offices of the user's organizations, with what their role there lets them do", async () => {
    await expect(result(ALICE, "list_offices")).resolves.toEqual({
      offices: [
        {
          id: "annex",
          name: "Annex",
          organization: "Globe",
          timeZone: "America/New_York",
          canBook: true,
          canManageRooms: false,
          googleCalendar: false,
          url: "https://board.test/rooms/annex",
        },
        {
          id: "hq",
          name: "HQ",
          organization: "Acme",
          timeZone: "Europe/London",
          canBook: true,
          canManageRooms: true,
          googleCalendar: true,
          url: "https://board.test/rooms/hq",
        },
      ],
    });
    await expect(result(CAROL, "list_offices")).resolves.toEqual({ offices: [] });
  });

  it("says when a role lets someone set rooms up, or doesn't let them book", async () => {
    setRole(db, DAN, "roomManager");
    expect((await result(DAN, "list_offices")).offices).toEqual([
      expect.objectContaining({ id: "hq", canBook: true, canManageRooms: true }),
    ]);
    seedOrganization(db, { [ALICE]: "owner", [DAN]: "r-viewers" }, { roles: { "r-viewers": [] } });
    expect((await result(DAN, "list_offices")).offices).toEqual([
      expect.objectContaining({ id: "hq", canBook: false, canManageRooms: false }),
    ]);
  });
});

describe("the office's own facilities", () => {
  const slot = { officeId: "hq", start: "2026-10-13T11:00", end: "2026-10-13T12:00" };

  beforeEach(() => {
    db.seed("offices/hq", { ...db.read("offices/hq"), facilities: { "f-zoom": "Zoom Room", "f-tv": "Big TV" } });
    db.seed("offices/hq/rooms/huddle", room("Huddle", "b", { customFacilities: ["f-zoom", "f-gone"] }));
  });

  it("names them on each room, leaving out any the office removed", async () => {
    const { offices } = await result(ALICE, "list_rooms", { officeId: "hq" });
    expect(offices[0].rooms[1]).toMatchObject({ name: "Huddle", amenities: [], customFacilities: ["Zoom Room"] });
    expect(offices[0].rooms[2]).not.toHaveProperty("customFacilities");

    const schedule = await result(ALICE, "get_room_schedule", { officeId: "hq", room: "huddle" });
    expect(schedule.room).toMatchObject({ customFacilities: ["Zoom Room"] });
  });

  it("finds free rooms that have them, by name in any case", async () => {
    const roomsFor = async (customFacilities: string[]) =>
      (await result(ALICE, "find_free_room", { ...slot, customFacilities })).rooms.map((found: { name: string }) => found.name);

    await expect(roomsFor([" zoom room "])).resolves.toEqual(["Huddle"]);
    await expect(roomsFor(["Zoom Room", "Big TV"])).resolves.toEqual([]);
    await expect(roomsFor(["Hot tub"])).resolves.toEqual([]);
    await expect(roomsFor([])).resolves.toEqual(["Phone booth", "Huddle"]);
  });

  it("skips a facility stored without a name", async () => {
    db.seed("offices/hq", { ...db.read("offices/hq"), facilities: { "f-zoom": "Zoom Room", "f-gone": 7 } });
    const { offices } = await result(ALICE, "list_rooms", { officeId: "hq" });
    expect(offices[0].rooms[1]).toMatchObject({ name: "Huddle", customFacilities: ["Zoom Room"] });
    const { rooms } = await result(ALICE, "find_free_room", { ...slot, customFacilities: ["Zoom Room"] });
    expect(rooms.map((found: { name: string }) => found.name)).toEqual(["Huddle"]);
  });

  it("finds nothing in an office that has none of its own", async () => {
    const { rooms } = await result(ALICE, "find_free_room", { ...slot, officeId: "annex", customFacilities: ["Zoom Room"] });
    expect(rooms).toEqual([]);
  });
});

describe("list_rooms", () => {
  it("shows every room and whether it's free now", async () => {
    const { offices } = await result(ALICE, "list_rooms");

    expect(offices.map((office: { id: string }) => office.id)).toEqual(["annex", "hq"]);
    expect(offices[1].rooms).toEqual([
      {
        id: "boardroom",
        name: "Boardroom",
        capacity: 8,
        floor: "2nd floor",
        amenities: ["display", "video-call"],
        checkInRequired: false,
        status: "busy",
        until: "2026-10-13T10:30:00.000Z",
        untilLocal: "2026-10-13 11:30",
        url: "https://board.test/rooms/hq/boardroom",
      },
      expect.objectContaining({ name: "Huddle", status: "free", untilLocal: "2026-10-13 12:00" }),
      expect.objectContaining({ name: "Phone booth", status: "check-in", until: "2026-10-13T09:05:00.000Z" }),
    ]);
    expect(offices[0].rooms).toEqual([expect.objectContaining({ name: "Loft", status: "free" })]);
    expect(offices[0].rooms[0]).not.toHaveProperty("until");
  });

  it("can stick to one office the user can see", async () => {
    const { offices } = await result(ALICE, "list_rooms", { officeId: "annex" });
    expect(offices).toHaveLength(1);
    expect(errorText(await call(CAROL, "list_rooms", { officeId: "hq" }))).toBe(
      "Office not found, or you're not in its organization.",
    );
  });
});

describe("room order", () => {
  it("breaks ties by name", async () => {
    db.seed("offices/annex/rooms/den", room("Den", "a", { capacity: 12 }));
    const names = (rooms: { name: string }[]) => rooms.map((found) => found.name);

    const { offices } = await result(ALICE, "list_rooms", { officeId: "annex" });
    expect(names(offices[0].rooms)).toEqual(["Den", "Loft"]);
    const free = await result(ALICE, "find_free_room", { officeId: "annex", start: "2026-10-13T11:00", end: "2026-10-13T12:00" });
    expect(names(free.rooms)).toEqual(["Den", "Loft"]);
  });
});

describe("find_free_room", () => {
  it("finds rooms free for the whole slot, smallest first, in each office's local time", async () => {
    const { rooms, count } = await result(ALICE, "find_free_room", { start: "2026-10-13T11:00", end: "2026-10-13T12:00" });

    expect(count).toBe(3);
    expect(rooms.map((found: { name: string }) => found.name)).toEqual(["Phone booth", "Huddle", "Loft"]);
    expect(rooms[2]).toMatchObject({ officeId: "annex", office: "Annex", url: "https://board.test/rooms/annex/loft" });
  });

  it("filters by seats and equipment", async () => {
    const slot = { start: "2026-10-13T11:00", end: "2026-10-13T12:00" };
    const roomsFor = async (args: Record<string, unknown>) =>
      (await result(ALICE, "find_free_room", { ...slot, ...args })).rooms.map((found: { name: string }) => found.name);

    await expect(roomsFor({ capacity: 2 })).resolves.toEqual(["Huddle", "Loft"]);
    await expect(roomsFor({ amenities: ["whiteboard"] })).resolves.toEqual(["Loft"]);
    await expect(
      roomsFor({ officeId: "hq", start: "2026-10-13T10:30:00Z", end: "2026-10-13T11:30:00+00:00" }),
    ).resolves.toEqual(["Phone booth", "Boardroom"]);
  });

  it("explains times it can't use", async () => {
    expect(errorText(await call(ALICE, "find_free_room", { start: "tomorrow", end: "2026-10-13T12:00" }))).toBe(
      'start must be a date-time like 2026-10-20T14:00, got "tomorrow".',
    );
    expect(errorText(await call(ALICE, "find_free_room", { start: "2026-10-13T12:00", end: "2026-10-13" }))).toContain(
      "end must be a date-time",
    );
    expect(errorText(await call(ALICE, "find_free_room", { start: "2026-10-13T12:00", end: "2026-10-13T11:00" }))).toBe(
      "end must be after start.",
    );
  });

  it("refuses dates and clock times that don't exist, rather than rolling them over", async () => {
    for (const start of ["2027-02-31T14:00", "2027-02-31T14:00Z", "2026-10-13T25:00", "2026-10-13T14:60+01:00", "2026-10-13T14:00:60", "2026-10-13T14:00+24:00"]) {
      expect(errorText(await call(ALICE, "find_free_room", { officeId: "hq", start, end: "2027-03-03T15:00" }))).toBe(
        `start must be a date-time like 2026-10-20T14:00, got "${start}".`,
      );
    }
  });

  it("keeps the seconds of a local time, as it does of one with an offset", async () => {
    const roomsUntil = async (end: string) =>
      (await result(ALICE, "find_free_room", { officeId: "hq", start: "2026-10-13T11:30", end })).rooms.map(
        (found: { name: string }) => found.name,
      );

    // The Huddle's standup starts at 12:00 London time, so a slot to 12:00 just fits and one to 12:00:30 doesn't.
    await expect(roomsUntil("2026-10-13T12:00")).resolves.toEqual(["Phone booth", "Huddle", "Boardroom"]);
    await expect(roomsUntil("2026-10-13T12:00:30")).resolves.toEqual(["Phone booth", "Boardroom"]);
    await expect(roomsUntil("2026-10-13T11:00:30Z")).resolves.toEqual(["Phone booth", "Boardroom"]);
    await expect(roomsUntil("2026-10-13T07:00:30-04:00")).resolves.toEqual(["Phone booth", "Boardroom"]);
    await expect(roomsUntil("2026-10-13T07:00-04:00")).resolves.toEqual(["Phone booth", "Huddle", "Boardroom"]);
    await expect(roomsUntil("2026-10-13T12:00:00.500")).resolves.toEqual(["Phone booth", "Boardroom"]);
  });
});

describe("get_room_schedule", () => {
  it("shows a room's day, by its name", async () => {
    const schedule = await result(ALICE, "get_room_schedule", { officeId: "hq", room: "huddle" });

    expect(schedule).toEqual({
      room: expect.objectContaining({ id: "huddle", url: "https://board.test/rooms/hq/huddle" }),
      date: "2026-10-13",
      timeZone: "Europe/London",
      bookings: [
        {
          id: "standup",
          title: "Standup",
          organizer: "Bob Brown",
          start: "2026-10-13T11:00:00.000Z",
          end: "2026-10-13T12:00:00.000Z",
          local: "2026-10-13 12:00 – 13:00",
          status: "confirmed",
        },
      ],
    });
    const tomorrow = await result(ALICE, "get_room_schedule", { officeId: "hq", room: "huddle", date: "2026-10-14" });
    expect(tomorrow.bookings).toEqual([]);
  });

  it("marks meetings from Google and ones checked in to", async () => {
    booking("hq", "google", "huddle", NOW + 4 * HOUR, NOW + 5 * HOUR, { source: "google", checkedInAt: at(NOW) });
    const { bookings } = await result(DAN, "get_room_schedule", { room: "Huddle" });
    expect(bookings[1]).toMatchObject({ title: "(no title)", fromGoogleCalendar: true, checkedIn: true });
  });

  it("asks which office, and names the rooms it has", async () => {
    expect(errorText(await call(ALICE, "get_room_schedule", { room: "Huddle" }))).toBe(
      "You can book rooms in several offices, so pass officeId: Annex (annex), HQ (hq).",
    );
    expect(errorText(await call(DAN, "get_room_schedule", { room: "Attic" }))).toBe(
      'No room called "Attic" in this office. Its rooms: Boardroom, Huddle, Phone booth.',
    );
    seedOrganization(db, { [CAROL]: "owner" }, { orgId: "carols" });
    db.seed("offices/empty", { name: "Empty", orgId: "carols", timeZone: "UTC" });
    expect(errorText(await call(CAROL, "get_room_schedule", { room: "Attic" }))).toBe(
      'No room called "Attic" in this office. Its rooms: none yet.',
    );
  });

  it("refuses days that don't exist", async () => {
    const response = await call(DAN, "get_room_schedule", { room: "Huddle", date: "2026-02-31" });
    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.content)).toContain("Use a date like 2026-10-20.");
  });
});

describe("book_room", () => {
  it("books a room as the signed-in user", async () => {
    const booked = await result(ALICE, "book_room", {
      officeId: "hq",
      room: "Huddle",
      start: "2026-10-13T14:00",
      end: "2026-10-13T15:00",
      title: "1:1",
    });

    expect(booked).toEqual({
      booking: {
        id: expect.any(String),
        room: "Huddle",
        title: "1:1",
        organizer: "Alice Adams",
        start: "2026-10-13T13:00:00.000Z",
        end: "2026-10-13T14:00:00.000Z",
        local: "2026-10-13 14:00 – 15:00",
        status: "confirmed",
      },
      officeId: "hq",
      url: "https://board.test/rooms/hq/huddle",
    });
    expect(db.read(`offices/hq/bookings/${booked.booking.id}`)).toMatchObject({
      organizer: { uid: ALICE, name: "Alice Adams", email: "alice@example.com" },
      source: "board",
    });
    expect(db.read("offices/hq/rooms/huddle")?.["bookingSeq"]).toBe(1);
  });

  it("books for someone Board knows little about, in their only office", async () => {
    const booked = await result(DAN, "book_room", { room: "booth", start: "2026-10-13T14:00", end: "2026-10-13T14:30" });
    expect(booked.booking).toMatchObject({ title: "(no title)", organizer: "Board user" });
    expect(db.read(`offices/hq/bookings/${booked.booking.id}`)?.["organizer"]).toEqual({ uid: DAN, name: "Board user", email: null });
  });

  it("describes the meeting and lists who's coming, members by name", async () => {
    const { booking } = await result(ALICE, "book_room", {
      officeId: "hq",
      room: "Huddle",
      start: "2026-10-13T14:00",
      end: "2026-10-13T15:00",
      title: "Roadmap",
      description: "Bring **numbers**",
      // Carol has a profile but isn't in the office's organization.
      attendees: ["BOB@example.com", "carol@example.com"],
    });
    expect(booking).toMatchObject({
      description: "Bring **numbers**",
      attendees: [
        { name: "Bob Brown", email: "bob@example.com" },
        { name: "carol@example.com", email: "carol@example.com" },
      ],
    });
    expect(db.read(`offices/hq/bookings/${booking.id}`)?.["attendees"]).toEqual([
      { uid: BOB, name: "Bob Brown", email: "bob@example.com" },
      { uid: null, name: "carol@example.com", email: "carol@example.com" },
    ]);
  });

  it("passes on why a booking can't be made", async () => {
    const clash = { officeId: "hq", room: "Boardroom", start: "2026-10-13T11:00", end: "2026-10-13T12:00" };
    expect(errorText(await call(ALICE, "book_room", clash))).toBe("The room is already booked for part of that time.");
    expect(errorText(await call(CAROL, "book_room", { room: "Huddle", start: "2026-10-13T14:00", end: "2026-10-13T15:00" }))).toBe(
      "Your organizations have no offices yet. Someone whose role manages offices can create one on Board's Rooms page.",
    );
  });
});

describe("cancel_booking", () => {
  it("cancels a booking for the person who made it", async () => {
    const { cancelled } = await result(BOB, "cancel_booking", { officeId: "hq", bookingId: "standup" });
    expect(cancelled).toMatchObject({ id: "standup", room: "Huddle", title: "Standup", status: "cancelled" });
  });

  it("passes on why it can't", async () => {
    expect(errorText(await call(DAN, "cancel_booking", { bookingId: "standup" }))).toBe(
      "Only the person who booked the room, or someone whose role manages everyone's bookings, can change this booking.",
    );
    booking("hq", "google", "huddle", NOW + 4 * HOUR, NOW + 5 * HOUR, { source: "google" });
    expect(errorText(await call(ALICE, "cancel_booking", { officeId: "hq", bookingId: "google" }))).toBe(
      "This meeting comes from Google Calendar. Change it there.",
    );
  });
});

describe("meetings and Board tasks", () => {
  const slot = { officeId: "hq", room: "Huddle", start: "2026-10-13T14:00", end: "2026-10-13T15:00" };

  it("books a room with an agenda from a board", async () => {
    const { booking } = await result(ALICE, "book_room", {
      ...slot,
      title: "Bug bash",
      boardId: "b1",
      taskIds: ["t-login", "t-docs"],
      showAgendaOnDisplay: true,
    });

    expect(booking.agenda).toEqual({
      boardId: "b1",
      tasks: [
        { taskId: "t-login", title: "Fix login bug" },
        { taskId: "t-docs", title: "Write docs" },
      ],
      showOnDisplay: true,
    });
    expect(errorText(await call(ALICE, "book_room", { ...slot, start: "2026-10-13T16:00", end: "2026-10-13T17:00", taskIds: ["t-login"] }))).toBe(
      "taskIds need a boardId: the board the tasks are on.",
    );
  });

  it("sets and clears a meeting's agenda", async () => {
    const { booking } = await result(BOB, "set_meeting_agenda", { officeId: "hq", bookingId: "standup", boardId: "b1", taskIds: ["t-api"] });
    expect(booking).toMatchObject({
      id: "standup",
      room: "Huddle",
      agenda: { boardId: "b1", tasks: [{ taskId: "t-api", title: "Build API" }], showOnDisplay: false },
    });

    const cleared = await result(BOB, "set_meeting_agenda", { officeId: "hq", bookingId: "standup" });
    expect(cleared.booking).not.toHaveProperty("agenda");
    expect(errorText(await call(DAN, "set_meeting_agenda", { bookingId: "standup" }))).toBe(
      "Only the person who booked the room, or someone whose role manages everyone's bookings, can change this booking.",
    );
  });

  it("adds action items to the agenda's board, and shows them on the schedule", async () => {
    await result(BOB, "set_meeting_agenda", { officeId: "hq", bookingId: "standup", boardId: "b1" });
    const added = await result(BOB, "add_meeting_action_items", {
      officeId: "hq",
      bookingId: "standup",
      items: ["Write release notes"],
      list: "In Progress",
    });

    expect(added).toEqual({
      added: [{ boardId: "b1", taskId: expect.any(String), title: "Write release notes" }],
      boardId: "b1",
      url: "https://board.test/board/b1",
    });
    expect(db.read(`boards/b1/tasks/${added.added[0].taskId}`)).toMatchObject({ listId: "l-doing", createdBy: BOB });
    const { bookings } = await result(BOB, "get_room_schedule", { officeId: "hq", room: "Huddle" });
    expect(bookings[0].actionItems).toEqual(added.added);
    expect(errorText(await call(DAN, "add_meeting_action_items", { bookingId: "standup", items: ["Ship it"] }))).toBe(
      "Board not found, or you're not one of its members.",
    );
  });

  it("keeps each action item to a task title's 70 characters", async () => {
    const items = ["Write release notes", "x".repeat(71)];
    expect(errorText(await call(BOB, "add_meeting_action_items", { officeId: "hq", bookingId: "standup", boardId: "b1", items }))).toContain(
      "Task titles are limited to 70 characters. Put the detail in the description.",
    );
    expect(db.list("boards/b1/tasks").map((path) => db.read(path)?.title)).not.toContain("Write release notes");
  });
});
