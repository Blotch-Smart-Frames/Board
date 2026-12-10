import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from "firebase-functions/v2";
import type { RoomDisplayPayload } from "@blotch/model";
import { createDisplayKey } from "../rooms/display-keys";
import { FRAME_HOOKS, MAX_HOOKS_PER_ROOM } from "../rooms/frame-hooks";
import { verifyDoorToken } from "../rooms/door-token";
import { Timestamp, createFakeFirestore } from "../testing/fake-firestore";
import { randomBytes } from "node:crypto";
import { GOOGLE_CALLBACK_PATH, GOOGLE_CONNECTIONS, GOOGLE_TOKEN_URL, REQUIRED_GOOGLE_SCOPES, startGoogleConnect } from "../google/oauth";
import { CALENDAR_CHANNELS, GOOGLE_NOTIFY_PATH } from "../google/watch";
import { hashSecret } from "../oauth/store";
import { createApiApp, DISPLAY_PATH, type ApiApp } from "./app";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.UTC(2026, 9, 13, 9, 0);
const ROOM = "offices/o1/rooms/r1";

let db: ReturnType<typeof createFakeFirestore>;
let app: ApiApp;
let now = NOW;
let key: string;

function seedBooking(id: string, start: number, end: number, fields: Record<string, unknown> = {}) {
  db.seed(`offices/o1/bookings/${id}`, {
    roomId: "r1",
    title: "Quarterly review",
    organizer: { uid: "u1", name: "Alice", email: "alice@example.com" },
    start: Timestamp.fromMillis(start),
    end: Timestamp.fromMillis(end),
    status: "confirmed",
    source: "board",
    checkInDeadline: null,
    checkedInAt: null,
    endedAt: null,
    ...fields,
  });
}

const get = (headers: Record<string, string> = {}, path = DISPLAY_PATH) =>
  app(new Request(`https://board.test${path}`, { headers }));
const display = (extra: Record<string, string> = {}) =>
  get({ authorization: `Bearer ${key}`, ...extra });

beforeEach(async () => {
  now = NOW;
  db = createFakeFirestore();
  db.seed("offices/o1", {
    name: "HQ",
    ownerId: "owner",
    memberIds: ["owner"],
    adminIds: [],
    timeZone: "Europe/London",
    updatedAt: Timestamp.fromMillis(NOW - HOUR),
  });
  db.seed(ROOM, {
    name: "Boardroom",
    capacity: 8,
    privacy: "full",
    checkIn: { required: true, releaseAfterMinutes: 10, opensMinutesBefore: 5 },
    walkUp: { enabled: true, anonymous: true, maxMinutes: 60 },
    updatedAt: Timestamp.fromMillis(NOW - HOUR),
  });
  ({ key } = await createDisplayKey(db.asFirestore(), { officeId: "o1", roomId: "r1", label: "Door" }, NOW));
  app = createApiApp({ db: db.asFirestore(), appUrl: "https://board.test", doorSecret: "door-secret", now: () => now });
});

describe("GET /api/v1/rooms/display", () => {
  it("returns the room's schedule for its display key", async () => {
    seedBooking("past", NOW - 3 * HOUR, NOW - 2 * HOUR);
    seedBooking("on", NOW - 30 * MINUTE, NOW + 30 * MINUTE, { checkedInAt: Timestamp.fromMillis(NOW - 30 * MINUTE) });
    seedBooking("cancelled", NOW + HOUR, NOW + 2 * HOUR, { status: "cancelled" });
    seedBooking("tomorrow", NOW + 23 * HOUR, NOW + 24 * HOUR);
    seedBooking("too-late", NOW + 25 * HOUR, NOW + 26 * HOUR);
    seedBooking("other-room", NOW, NOW + HOUR, { roomId: "r2" });

    const response = await display();

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("cache-control")).toBe("private, max-age=30");
    const payload = (await response.json()) as RoomDisplayPayload;
    expect(payload.room).toEqual({ name: "Boardroom", timeZone: "Europe/London", capacity: 8, checkInRequired: true });
    expect(payload.bookings.map((booking) => booking.start)).toEqual([NOW - 30 * MINUTE, NOW + 23 * HOUR]);
    expect(payload.bookings[0]).toMatchObject({ title: "Quarterly review", organizer: "Alice", checkedIn: true });
    expect(JSON.stringify(payload)).not.toContain("alice@example.com");
    expect(JSON.stringify(payload)).not.toContain(key);

    const link = new URL(payload.actionUrl);
    expect(`${link.origin}${link.pathname}`).toBe("https://board.test/r/o1/r1");
    const token = link.searchParams.get("t") as string;
    expect(token).toMatch(/^d/);
    expect(verifyDoorToken({ secret: "door-secret", officeId: "o1", roomId: "r1", version: 0 }, token, NOW)).toBe(true);
  });

  it("answers a matching ETag with 304 until something changes", async () => {
    const first = await display();
    const etag = first.headers.get("etag") as string;
    expect(etag).toMatch(/^W\/"/);

    const unchanged = await display({ "if-none-match": etag });
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers.get("etag")).toBe(etag);

    db.seed(ROOM, { ...db.read(ROOM), bookingSeq: 1 });
    expect((await display({ "if-none-match": etag })).status).toBe(200);
  });

  it("finds the ETag in a list, compares it weakly, and treats * as a match", async () => {
    const etag = (await display()).headers.get("etag") as string;
    const strong = etag.slice(2);

    for (const header of [`"older", ${etag}`, strong, `W/"a,b" , ${strong}`, "*"]) {
      expect((await display({ "if-none-match": header })).status).toBe(304);
    }
    for (const header of [`"older", W/"a,${strong.slice(1, -1)}"`, "not-a-tag"]) {
      expect((await display({ "if-none-match": header })).status).toBe(200);
    }
  });

  it("sends a fresh QR code link once the room's door links are replaced", async () => {
    const etag = (await display()).headers.get("etag") as string;
    db.seed(ROOM, { ...db.read(ROOM), doorTokenVersion: 1 });

    const replaced = await display({ "if-none-match": etag });

    expect(replaced.status).toBe(200);
    const { actionUrl } = (await replaced.json()) as RoomDisplayPayload;
    const token = new URL(actionUrl).searchParams.get("t") as string;
    expect(verifyDoorToken({ secret: "door-secret", officeId: "o1", roomId: "r1", version: 1 }, token, NOW)).toBe(true);
  });

  it("refreshes the ETag each hour as the window moves", async () => {
    const etag = (await display()).headers.get("etag") as string;
    now = NOW + HOUR;
    expect((await display({ "if-none-match": etag })).status).toBe(200);
  });

  it("records when a key was last used, at most every five minutes", async () => {
    const keyDoc = () => db.list("roomKeys").map((path) => db.read(path))[0] as Record<string, Timestamp>;
    await display();
    expect(keyDoc()["lastUsedAt"]?.toMillis()).toBe(NOW);

    now = NOW + 4 * MINUTE;
    await display();
    expect(keyDoc()["lastUsedAt"]?.toMillis()).toBe(NOW);

    now = NOW + 5 * MINUTE;
    await display();
    expect(keyDoc()["lastUsedAt"]?.toMillis()).toBe(NOW + 5 * MINUTE);
  });

  it("still answers if recording the use fails", async () => {
    vi.spyOn(db, "write").mockImplementationOnce(() => {
      throw new Error("contention");
    });
    expect((await display()).status).toBe(200);
    expect(logger.warn).toHaveBeenCalledWith("Couldn't record display key use", expect.anything());
  });

  it("explains a missing, malformed or revoked key in the body", async () => {
    const attempts: Record<string, string>[] = [
      {},
      { authorization: "Basic abc" },
      { authorization: "Bearer nope" },
      { authorization: "Bearer bdk_unknown" },
      { authorization: `Bearer bdk_${"x".repeat(200)}` },
    ];
    for (const headers of attempts) {
      const response = await get(headers);
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({
        error: {
          code: "invalid_key",
          message: "Display key not recognized. Create a new one in the room's settings in Board.",
        },
      });
    }
  });

  it("says when the room has gone", async () => {
    await db.doc(ROOM).delete();
    const response = await display();
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
  });

  it("limits how often one key may poll", async () => {
    for (let i = 0; i < 60; i += 1) await display();
    const response = await display();
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: { code: "rate_limited" } });
  });

  it("serves made-up bookings for the demo key", async () => {
    const response = await get({ authorization: "Bearer bdk_demo" });
    expect(response.status).toBe(200);
    const payload = (await response.json()) as RoomDisplayPayload;
    expect(payload.room.name).toBe("Demo room");
    expect(payload.actionUrl).toBe("https://board.test");
  });

  it("hides failures behind a generic error", async () => {
    vi.spyOn(db, "runQuery").mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const response = await display();
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: { code: "server_error" } });
    expect(logger.error).toHaveBeenCalledWith("API request failed", expect.objectContaining({ pathname: DISPLAY_PATH }));
  });
});

describe("GET /api/google/oauth/callback", () => {
  const google = {
    clientId: "client-1",
    clientSecret: "secret",
    tokenKey: randomBytes(32).toString("base64"),
    appUrl: "https://board.test",
  };
  const idToken = `h.${Buffer.from(
    JSON.stringify({ aud: "client-1", iss: "https://accounts.google.com", email: "rooms@example.com" }),
  ).toString("base64url")}.s`;
  const fetch = vi.fn(async (input: string | URL | Request) =>
    String(input) === GOOGLE_TOKEN_URL
      ? new Response(
          JSON.stringify({
            access_token: "at",
            refresh_token: "rt",
            scope: REQUIRED_GOOGLE_SCOPES.join(" "),
            id_token: idToken,
          }),
        )
      : new Response(null),
  );

  beforeEach(() => {
    db.seed("offices/o1", { ...db.read("offices/o1"), adminIds: ["admin"], memberIds: ["owner", "admin"] });
    app = createApiApp({
      db: db.asFirestore(),
      appUrl: "https://board.test",
      doorSecret: "door-secret",
      google,
      fetch,
      now: () => now,
    });
  });

  const callback = (query: string, method = "GET") =>
    app(new Request(`https://board.test${GOOGLE_CALLBACK_PATH}?${query}`, { method }));

  it("connects the account and sends the admin back to the office", async () => {
    const url = new URL(
      await startGoogleConnect({ db: db.asFirestore(), fetch, now: () => now, config: google }, { officeId: "o1", uid: "admin" }),
    );
    const response = await callback(`state=${url.searchParams.get("state")}&code=abc`);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://board.test/rooms/o1?google=connected");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(db.list(GOOGLE_CONNECTIONS)).toEqual([`${GOOGLE_CONNECTIONS}/o1`]);
  });

  it("sends the admin back to the office with what went wrong", async () => {
    const response = await callback(`state=o1.${"a".repeat(43)}&code=abc`);
    expect(response.headers.get("location")).toBe("https://board.test/rooms/o1?google=expired");
  });

  it("sends them to the rooms page when it can't tell which office", async () => {
    app = createApiApp({ db: db.asFirestore(), appUrl: "https://board.test", doorSecret: "s", google });
    const response = await callback("error=access_denied");
    expect(response.headers.get("location")).toBe("https://board.test/rooms?google=error");
  });

  it("still sends them back when finishing fails", async () => {
    vi.spyOn(db, "runTransaction").mockRejectedValueOnce(new Error("contention"));
    const response = await callback(`state=o1.${"a".repeat(43)}&code=abc`);
    expect(response.headers.get("location")).toBe("https://board.test/rooms?google=error");
    expect(logger.error).toHaveBeenCalledWith("Couldn't finish connecting a Google account", expect.anything());
  });

  it("isn't served for other methods, or without Google set up", async () => {
    expect((await callback("state=x", "POST")).status).toBe(404);
    app = createApiApp({ db: db.asFirestore(), appUrl: "https://board.test", doorSecret: "s" });
    expect((await callback("state=x")).status).toBe(404);
  });
});

describe("POST /api/google/calendar/notify", () => {
  const CHANNEL = "0b6c3f7e-1d2a-4c5b-8e9f-0a1b2c3d4e5f";
  const enqueueSync = vi.fn(async () => undefined);
  const notify = (headers: Record<string, string>, method = "POST") =>
    app(new Request(`https://board.test${GOOGLE_NOTIFY_PATH}`, { method, headers }));
  const fromGoogle = (fields: Record<string, string> = {}) => ({
    "x-goog-channel-id": CHANNEL,
    "x-goog-channel-token": "channel-token",
    "x-goog-resource-id": "res-1",
    "x-goog-resource-state": "exists",
    ...fields,
  });

  beforeEach(() => {
    enqueueSync.mockClear();
    db.seed(`${CALENDAR_CHANNELS}/${CHANNEL}`, {
      officeId: "o1",
      roomId: "r1",
      calendarId: "c1",
      tokenHash: hashSecret("channel-token"),
      resourceId: "res-1",
      expiresAt: Timestamp.fromMillis(NOW + HOUR),
    });
    app = createApiApp({ db: db.asFirestore(), appUrl: "https://board.test", doorSecret: "s", enqueueSync, now: () => now });
  });

  it("queues a sync of the room whose calendar changed", async () => {
    const response = await notify(fromGoogle());
    expect(response.status).toBe(204);
    expect(enqueueSync).toHaveBeenCalledWith({ officeId: "o1", roomId: "r1" }, now);
  });

  it("only acknowledges the message that opens a channel", async () => {
    expect((await notify(fromGoogle({ "x-goog-resource-state": "sync" }))).status).toBe(204);
    expect(enqueueSync).not.toHaveBeenCalled();
  });

  it("turns away notifications it can't trace to a channel Board opened", async () => {
    for (const headers of [
      fromGoogle({ "x-goog-channel-token": "guess" }),
      fromGoogle({ "x-goog-resource-id": "res-2" }),
      fromGoogle({ "x-goog-channel-id": "1b6c3f7e-1d2a-4c5b-8e9f-0a1b2c3d4e5f" }),
      fromGoogle({ "x-goog-channel-id": "../oauthTokens/x" }),
      {},
    ]) {
      expect((await notify(headers)).status).toBe(404);
    }
    expect(enqueueSync).not.toHaveBeenCalled();
  });

  it("isn't served for other methods, or without a sync queue", async () => {
    expect((await notify(fromGoogle(), "GET")).status).toBe(404);
    app = createApiApp({ db: db.asFirestore(), appUrl: "https://board.test", doorSecret: "s" });
    expect((await notify(fromGoogle())).status).toBe(404);
  });
});

describe("display push addresses", () => {
  const HOOK = "https://live.blotch.app/hook/frame/device-1/widget/install-1";
  const withHook = (url: string) => display({ "x-blotch-hook-url": url });

  it("records the push address a display sends, once an hour", async () => {
    expect((await withHook(HOOK)).status).toBe(200);
    expect(db.list(FRAME_HOOKS).map((path) => db.read(path))).toEqual([
      expect.objectContaining({ officeId: "o1", roomId: "r1", url: HOOK }),
    ]);
    // Recording runs a transaction; nothing else in a display fetch does.
    const write = vi.spyOn(db, "runTransaction");

    now = NOW + 59 * MINUTE;
    await withHook(HOOK);
    expect(write).not.toHaveBeenCalled();

    now = NOW + HOUR;
    await withHook(HOOK);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("records it on a 304 too, since displays poll with their ETag", async () => {
    const etag = (await display()).headers.get("etag") as string;
    const response = await display({ "if-none-match": etag, "x-blotch-hook-url": HOOK });
    expect(response.status).toBe(304);
    expect(db.list(FRAME_HOOKS)).toHaveLength(1);
  });

  it("ignores addresses Board won't call, and still answers", async () => {
    for (const url of ["https://evil.example/hook/frame/d/widget/w", "http://live.blotch.app/x"]) {
      expect((await withHook(url)).status).toBe(200);
    }
    expect(db.list(FRAME_HOOKS)).toEqual([]);
  });

  it("calls only the hosts it's given", async () => {
    app = createApiApp({
      db: db.asFirestore(),
      appUrl: "https://board.test",
      doorSecret: "door-secret",
      hookHosts: ["staging.blotch.app"],
      now: () => now,
    });
    await withHook(HOOK);
    await withHook("https://staging.blotch.app/hook/frame/d/widget/w");
    expect(db.list(FRAME_HOOKS).map((path) => db.read(path)?.["url"])).toEqual([
      "https://staging.blotch.app/hook/frame/d/widget/w",
    ]);
  });

  it("warns when the room has too many displays, and tries again later", async () => {
    for (let i = 0; i < MAX_HOOKS_PER_ROOM; i += 1) {
      db.seed(`${FRAME_HOOKS}/h${i}`, {
        officeId: "o1",
        roomId: "r1",
        url: `https://live.blotch.app/hook/frame/d${i}/widget/w${i}`,
        lastSeenAt: Timestamp.fromMillis(NOW),
        // One of them stops fetching, and its hook expires a minute later.
        expiresAt: Timestamp.fromMillis(i === 0 ? NOW + MINUTE : NOW + HOUR),
      });
    }
    expect((await withHook(HOOK)).status).toBe(200);
    expect(logger.warn).toHaveBeenCalledWith("Room has too many displays to push to", {
      officeId: "o1",
      roomId: "r1",
    });

    now = NOW + 2 * MINUTE;
    await withHook(HOOK);
    expect(db.list(FRAME_HOOKS).map((path) => db.read(path)?.["url"])).toContain(HOOK);
  });

  it("still answers when the address can't be recorded", async () => {
    vi.spyOn(db, "runTransaction").mockRejectedValueOnce(new Error("contention"));
    expect((await withHook(HOOK)).status).toBe(200);
    expect(logger.warn).toHaveBeenCalledWith("Couldn't record a display's push address", expect.anything());
  });
});

describe("the API app", () => {
  it("answers CORS preflight requests", async () => {
    const response = await app(new Request(`https://board.test${DISPLAY_PATH}`, { method: "OPTIONS" }));
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-headers")).toContain("x-blotch-hook-url");
  });

  it("404s unknown endpoints and methods", async () => {
    expect((await get({}, "/api/v1/nope")).status).toBe(404);
    const post = await app(new Request(`https://board.test${DISPLAY_PATH}`, { method: "POST" }));
    expect(post.status).toBe(404);
  });

  it("uses the clock by default", async () => {
    const real = createApiApp({ db: db.asFirestore(), appUrl: "https://board.test", doorSecret: "s" });
    const response = await real(new Request(`https://board.test${DISPLAY_PATH}`, { headers: { authorization: "Bearer bdk_demo" } }));
    expect(((await response.json()) as RoomDisplayPayload).generatedAt).toBeGreaterThan(NOW);
  });
});
