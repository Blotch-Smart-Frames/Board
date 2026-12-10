import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from "firebase-functions/v2";
import { RoomsError } from "../rooms/errors";
import { createFakeFirestore } from "../testing/fake-firestore";
import { CALENDAR_API } from "./calendar-client";
import { GOOGLE_CONNECTIONS, GOOGLE_REVOKE_URL, GOOGLE_TOKEN_URL, type GoogleDeps } from "./oauth";
import { disconnectGoogle, linkRoomCalendar, unlinkRoomCalendar } from "./room-calendar";
import { encryptToken } from "./token-crypto";

const KEY = randomBytes(32).toString("base64");
const CALENDARS = [
  { id: "c_1@resource.calendar.google.com", summary: "Boardroom (8)", accessRole: "writer" },
  { id: "busy@example.com", summary: "Busy only", accessRole: "freeBusyReader" },
  { id: "team@example.com", summary: "Team", accessRole: "reader" },
];

let db: ReturnType<typeof createFakeFirestore>;
const fetch = vi.fn(async (input: string | URL) =>
  input.toString() === GOOGLE_TOKEN_URL
    ? new Response(JSON.stringify({ access_token: "at" }))
    : new Response(JSON.stringify({ items: CALENDARS })),
);

const deps = (): GoogleDeps => ({
  db: db.asFirestore(),
  fetch: fetch as typeof globalThis.fetch,
  now: () => 0,
  config: { clientId: "client", clientSecret: "secret", tokenKey: KEY, appUrl: "https://board.test" },
});
const link = (roomId: string, calendarId: string) =>
  linkRoomCalendar(deps(), { officeId: "o1", roomId, calendarId });

beforeEach(() => {
  fetch.mockClear();
  db = createFakeFirestore();
  db.seed(`${GOOGLE_CONNECTIONS}/o1`, {
    officeId: "o1",
    email: "rooms@example.com",
    refreshToken: encryptToken("rt", KEY, `${GOOGLE_CONNECTIONS}/o1`),
  });
  db.seed("offices/o1", { name: "HQ", google: { email: "rooms@example.com", status: "connected" } });
  db.seed("offices/o1/rooms/r1", { name: "Boardroom" });
  db.seed("offices/o1/rooms/r2", { name: "Huddle" });
});

describe("linkRoomCalendar", () => {
  it("links a calendar the account can read, under its name", async () => {
    await expect(link("r1", "c_1@resource.calendar.google.com")).resolves.toEqual({
      id: "c_1@resource.calendar.google.com",
      name: "Boardroom (8)",
      access: "writer",
    });
    expect(db.read("offices/o1/rooms/r1")?.["calendar"]).toEqual({
      id: "c_1@resource.calendar.google.com",
      name: "Boardroom (8)",
      access: "writer",
    });
  });

  it("lets a room swap to another calendar, but not take one another room uses", async () => {
    await link("r1", "team@example.com");
    await expect(link("r1", "c_1@resource.calendar.google.com")).resolves.toMatchObject({ access: "writer" });
    await expect(link("r2", "c_1@resource.calendar.google.com")).rejects.toEqual(
      new RoomsError("failed-precondition", '"Boardroom" already uses that calendar.'),
    );
  });

  it("refuses a calendar it can't see, or only sees busy times for", async () => {
    await expect(link("r1", "nope@example.com")).rejects.toEqual(
      new RoomsError("not-found", "The connected Google account can't see that calendar."),
    );
    await expect(link("r1", "busy@example.com")).rejects.toMatchObject({
      code: "failed-precondition",
      message: expect.stringContaining("only see when that calendar is busy"),
    });
    expect(db.read("offices/o1/rooms/r1")?.["calendar"]).toBeUndefined();
  });

  it("checks again, with the write, what changed while Google was asked", async () => {
    /** Runs `change` while Google is listing the calendars. */
    const meanwhile = (change: () => void) =>
      fetch
        .mockImplementationOnce(async () => new Response(JSON.stringify({ access_token: "at" })))
        .mockImplementationOnce(async () => {
          change();
          return new Response(JSON.stringify({ items: CALENDARS }));
        });

    // Another admin linked the calendar to another room.
    meanwhile(() => db.seed("offices/o1/rooms/r2", { name: "Huddle", calendar: { id: "team@example.com" } }));
    await expect(link("r1", "team@example.com")).rejects.toEqual(
      new RoomsError("failed-precondition", '"Huddle" already uses that calendar.'),
    );
    // The room was deleted.
    meanwhile(() => void db.asFirestore().doc("offices/o1/rooms/r1").delete());
    await expect(link("r1", "c_1@resource.calendar.google.com")).rejects.toEqual(
      new RoomsError("not-found", "Room not found."),
    );
    // The office disconnected Google.
    db.seed("offices/o1/rooms/r1", { name: "Boardroom" });
    meanwhile(() => db.seed("offices/o1", { name: "HQ", google: null }));
    await expect(link("r1", "c_1@resource.calendar.google.com")).rejects.toEqual(
      new RoomsError("failed-precondition", "Connect a Google account first."),
    );
    // The office connected another account, which may not see the calendar.
    db.seed("offices/o1", { name: "HQ", google: { email: "rooms@example.com", status: "connected" } });
    meanwhile(() => db.seed("offices/o1", { name: "HQ", google: { email: "other@example.com", status: "connected" } }));
    await expect(link("r1", "c_1@resource.calendar.google.com")).rejects.toEqual(
      new RoomsError(
        "failed-precondition",
        "The office connected another Google account meanwhile. Choose the calendar again.",
      ),
    );
    expect(db.read("offices/o1/rooms/r1")?.["calendar"]).toBeUndefined();
  });

  it("refuses a room that doesn't exist, before asking Google", async () => {
    await expect(link("gone", "team@example.com")).rejects.toEqual(new RoomsError("not-found", "Room not found."));
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("unlinkRoomCalendar", () => {
  it("unlinks a room's calendar", async () => {
    await link("r1", "team@example.com");
    await unlinkRoomCalendar(deps(), { officeId: "o1", roomId: "r1" });
    expect(db.read("offices/o1/rooms/r1")?.["calendar"]).toBeNull();
  });

  it("refuses a room that doesn't exist", async () => {
    await expect(unlinkRoomCalendar(deps(), { officeId: "o1", roomId: "gone" })).rejects.toEqual(
      new RoomsError("not-found", "Room not found."),
    );
  });
});

describe("disconnectGoogle", () => {
  const sync = (officeId: string, roomId: string, channel: unknown) => ({
    officeId,
    roomId,
    calendarId: "c1",
    channel,
    leaseUntil: 0,
    dirty: false,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    db.seed("offices/o1", { name: "HQ", google: { email: "rooms@example.com", status: "connected" } });
  });

  it("closes the rooms' channels, unlinks them, clears the office's account and revokes it", async () => {
    db.seed("offices/o1/rooms/r1", { name: "Boardroom", calendar: { id: "c1", name: "C1", access: "writer" } });
    db.seed("calendarSync/o1__r1", sync("o1", "r1", { id: "ch1", resourceId: "res1", expiration: 1 }));
    db.seed("calendarSync/o1__r2", sync("o1", "r2", null));
    db.seed("calendarSync/o2__r9", sync("o2", "r9", null));
    db.seed("calendarChannels/ch1", { officeId: "o1", roomId: "r1" });

    await disconnectGoogle(deps(), "o1");

    expect(db.read("offices/o1")?.["google"]).toBeNull();
    expect(db.read("offices/o1/rooms/r1")?.["calendar"]).toBeNull();
    expect(db.read("offices/o1/rooms/r2")).toEqual({ name: "Huddle" });
    expect(db.list("calendarSync")).toEqual(["calendarSync/o2__r9"]);
    expect(db.list("calendarChannels")).toEqual([]);
    expect(db.list(GOOGLE_CONNECTIONS)).toEqual([]);
    const urls = fetch.mock.calls.map(([input]) => input.toString());
    expect(urls).toContain(`${CALENDAR_API}/channels/stop`);
    expect(urls.at(-1)).toBe(GOOGLE_REVOKE_URL);
    expect(logger.info).toHaveBeenCalledWith("Google account disconnected", { officeId: "o1", unlinked: 1 });
  });

  it("tidies up even with no connection left to revoke", async () => {
    await db.asFirestore().doc(`${GOOGLE_CONNECTIONS}/o1`).delete();
    await disconnectGoogle(deps(), "o1");
    expect(db.read("offices/o1")?.["google"]).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
