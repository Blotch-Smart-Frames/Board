import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";

vi.mock("firebase-admin/firestore", () => import("../testing/fake-firestore"));
vi.mock("firebase-functions/v2", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("firebase-functions/params", () => ({
  defineString: () => ({ value: () => "https://board.test/" }),
  defineSecret: () => ({ value: () => "door-secret" }),
}));
vi.mock("firebase-functions/v2/https", () => {
  class HttpsError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  }
  return { HttpsError, onCall: (_opts: unknown, handler: unknown) => handler };
});
vi.mock("../firebase", () => ({ getDb: vi.fn() }));

import { getDb } from "../firebase";
import { hashSecret } from "../oauth/store";
import { MAX_DISPLAY_KEYS } from "@blotch/model";
import { resolveDisplayKey } from "../rooms/display-keys";
import { verifyDoorToken } from "../rooms/door-token";
import { Timestamp, createFakeFirestore } from "../testing/fake-firestore";
import { ORG_ID, seedOrganization } from "../testing/org-fixtures";
import { randomBytes } from "node:crypto";
import { logger } from "firebase-functions/v2";
import { GOOGLE_AUTH_URL, GOOGLE_CONNECTIONS, GOOGLE_TOKEN_URL } from "../google/oauth";
import { encryptToken } from "../google/token-crypto";
import { roomsAdmin, runRoomsAdmin } from "./rooms-admin";

const NOW = Date.UTC(2026, 9, 13, 9, 0);
const ROOM = "offices/o1/rooms/r1";

type Callable = (request: CallableRequest<unknown>) => Promise<Record<string, unknown>>;
const call = roomsAdmin as unknown as Callable;
const as = (uid: string | null, data: unknown) =>
  ({ auth: uid ? { uid, token: {} } : undefined, data }) as unknown as CallableRequest<unknown>;

let db: ReturnType<typeof createFakeFirestore>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db = createFakeFirestore();
  vi.mocked(getDb).mockReturnValue(db.asFirestore());
  seedOrganization(db, { owner: "owner", admin: "admin", manager: "roomManager", member: "member" });
  db.seed("offices/o1", { name: "HQ", orgId: ORG_ID, timeZone: "Europe/London" });
  db.seed(ROOM, { name: "Boardroom" });
});

const room = { officeId: "o1", roomId: "r1" };

describe("roomsAdmin", () => {
  it("is for signed-in roles that manage rooms, with a valid request", async () => {
    await expect(call(as(null, { action: "getDoorLink", ...room }))).rejects.toMatchObject({
      code: "unauthenticated",
    });
    await expect(call(as("admin", { action: "nope" }))).rejects.toMatchObject({
      code: "invalid-argument",
    });
    await expect(call(as("member", { action: "getDoorLink", ...room }))).rejects.toMatchObject({
      code: "permission-denied",
      message: "Your role can't manage rooms.",
    });
    await expect(call(as("stranger", { action: "getDoorLink", ...room }))).rejects.toMatchObject({
      code: "not-found",
    });
  });

  it("lets room managers set up a room's door, but not the office's Google account", async () => {
    await expect(call(as("manager", { action: "getDoorLink", ...room }))).resolves.toMatchObject({
      url: expect.any(String),
    });
    for (const action of ["startGoogleConnect", "disconnectGoogle"]) {
      await expect(call(as("manager", { action, officeId: "o1" }))).rejects.toMatchObject({
        code: "permission-denied",
        message: "Your role can't manage offices.",
      });
    }
  });

  it("rethrows unexpected errors untouched", async () => {
    const failure = new Error("Firestore is down");
    vi.spyOn(db, "runTransaction").mockRejectedValueOnce(failure);
    await expect(
      call(as("admin", { action: "createDisplayKey", ...room, label: "Door" })),
    ).rejects.toBe(failure);
  });

  describe("display keys", () => {
    it("creates a key, shown once, that resolves to the room", async () => {
      const { key, keyId } = await call(
        as("admin", { action: "createDisplayKey", ...room, label: "  Frame by the door  " }),
      );
      expect(key).toMatch(/^bdk_[\w-]{43}$/);
      expect(db.read(ROOM)?.["displayKeys"]).toEqual([
        { id: keyId, label: "Frame by the door", last4: (key as string).slice(-4), createdAt: expect.any(Timestamp) },
      ]);
      expect(db.read(`roomKeys/${hashSecret(key as string)}`)).toMatchObject({
        officeId: "o1",
        roomId: "r1",
        keyId,
        lastUsedAt: null,
      });
      expect(JSON.stringify(db.read(ROOM))).not.toContain(key);
      await expect(resolveDisplayKey(db.asFirestore(), key as string)).resolves.toMatchObject({
        data: { roomId: "r1" },
      });
    });

    it("caps the keys per room", async () => {
      db.seed(ROOM, {
        name: "Boardroom",
        displayKeys: Array.from({ length: MAX_DISPLAY_KEYS }, (_, i) => ({ id: `k${i}` })),
      });
      await expect(
        call(as("owner", { action: "createDisplayKey", ...room, label: "One more" })),
      ).rejects.toMatchObject({ code: "failed-precondition" });
    });

    it("refuses a key for a missing room", async () => {
      await expect(
        call(as("owner", { action: "createDisplayKey", officeId: "o1", roomId: "gone", label: "Door" })),
      ).rejects.toMatchObject({ code: "not-found", message: "Room not found." });
    });

    it("revokes a key so it stops resolving", async () => {
      const { key, keyId } = await call(as("admin", { action: "createDisplayKey", ...room, label: "Door" }));
      await call(as("admin", { action: "createDisplayKey", ...room, label: "Lobby" }));

      await expect(call(as("admin", { action: "revokeDisplayKey", ...room, keyId }))).resolves.toEqual({});

      await expect(resolveDisplayKey(db.asFirestore(), key as string)).resolves.toBeNull();
      expect(db.read(ROOM)?.["displayKeys"]).toEqual([expect.objectContaining({ label: "Lobby" })]);
      await expect(
        call(as("admin", { action: "revokeDisplayKey", ...room, keyId })),
      ).rejects.toMatchObject({ code: "not-found" });
    });

    it("still removes a key whose room has gone", async () => {
      const { key, keyId } = await call(as("admin", { action: "createDisplayKey", ...room, label: "Door" }));
      await db.doc(ROOM).delete();

      await call(as("admin", { action: "revokeDisplayKey", ...room, keyId }));
      await expect(resolveDisplayKey(db.asFirestore(), key as string)).resolves.toBeNull();
    });
  });

  describe("door links", () => {
    it("gives a printed link that the room's token check accepts", async () => {
      const { url } = await call(as("admin", { action: "getDoorLink", ...room }));
      const link = new URL(url as string);
      expect(`${link.origin}${link.pathname}`).toBe("https://board.test/r/o1/r1");
      const token = link.searchParams.get("t") as string;
      expect(token).toMatch(/^p/);
      expect(verifyDoorToken({ secret: "door-secret", ...room, version: 0 }, token, NOW)).toBe(true);
    });

    it("rotates the links, retiring the old ones", async () => {
      const { url: before } = await call(as("admin", { action: "getDoorLink", ...room }));
      const { url: after } = await call(as("owner", { action: "rotateDoorLinks", ...room }));

      expect(after).not.toBe(before);
      expect(db.read(ROOM)?.["doorTokenVersion"]).toBe(1);
      const oldToken = new URL(before as string).searchParams.get("t") as string;
      expect(verifyDoorToken({ secret: "door-secret", ...room, version: 1 }, oldToken, NOW)).toBe(false);
    });

    it("refuses links for a missing room", async () => {
      const gone = { officeId: "o1", roomId: "gone" };
      await expect(call(as("admin", { action: "getDoorLink", ...gone }))).rejects.toMatchObject({ code: "not-found" });
      await expect(call(as("admin", { action: "rotateDoorLinks", ...gone }))).rejects.toMatchObject({ code: "not-found" });
    });
  });

  describe("Google", () => {
    const KEY = randomBytes(32).toString("base64");
    const google = { clientId: "client", clientSecret: "secret", tokenKey: KEY, appUrl: "https://board.test" };
    const fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === GOOGLE_TOKEN_URL) return new Response(JSON.stringify({ access_token: "at" }));
      if (url.includes("calendarList")) {
        return new Response(JSON.stringify({ items: [{ id: "cal@example.com", summary: "Cal", accessRole: "owner" }] }));
      }
      return new Response(null);
    });
    const admin = (data: Record<string, unknown>) =>
      runRoomsAdmin(as("admin", data), { db: db.asFirestore(), now: () => NOW, fetch, google: () => google });

    beforeEach(() => {
      db.seed(`${GOOGLE_CONNECTIONS}/o1`, {
        officeId: "o1",
        email: "rooms@example.com",
        refreshToken: encryptToken("rt", KEY, `${GOOGLE_CONNECTIONS}/o1`),
      });
      db.seed("offices/o1", { ...db.read("offices/o1"), google: { email: "rooms@example.com", status: "connected" } });
    });

    it("starts connecting an account", async () => {
      const { url } = (await admin({ action: "startGoogleConnect", officeId: "o1" })) as { url: string };
      expect(url.startsWith(GOOGLE_AUTH_URL)).toBe(true);
      expect(logger.info).toHaveBeenCalledWith("Room admin action", {
        action: "startGoogleConnect",
        officeId: "o1",
        roomId: undefined,
      });
    });

    it("lists calendars, and links and unlinks a room's", async () => {
      await expect(admin({ action: "listGoogleCalendars", officeId: "o1" })).resolves.toEqual({
        calendars: [{ id: "cal@example.com", name: "Cal", access: "owner", primary: false, isResource: false }],
      });
      await expect(admin({ action: "linkCalendar", ...room, calendarId: "cal@example.com" })).resolves.toEqual({});
      expect(db.read(ROOM)?.["calendar"]).toEqual({ id: "cal@example.com", name: "Cal", access: "owner" });
      await expect(admin({ action: "unlinkCalendar", ...room })).resolves.toEqual({});
      expect(db.read(ROOM)?.["calendar"]).toBeNull();
    });

    it("disconnects the account", async () => {
      await expect(admin({ action: "disconnectGoogle", officeId: "o1" })).resolves.toEqual({});
      expect(db.read("offices/o1")?.["google"]).toBeNull();
      expect(db.list(GOOGLE_CONNECTIONS)).toEqual([]);
    });

    it("turns Google's refusals into errors for the admin", async () => {
      await expect(admin({ action: "linkCalendar", ...room, calendarId: "other@example.com" })).rejects.toMatchObject({
        code: "not-found",
        message: "The connected Google account can't see that calendar.",
      });
      await expect(admin({ action: "linkCalendar", ...room })).rejects.toMatchObject({ code: "invalid-argument" });
    });

    it("reads the OAuth client from the function's params by default", async () => {
      const { url } = await call(as("admin", { action: "startGoogleConnect", officeId: "o1" }));
      expect(new URL(url as string).searchParams.get("client_id")).toBe("https://board.test/");
    });
  });

  it("uses the given deps", async () => {
    const result = await runRoomsAdmin(as("admin", { action: "getDoorLink", ...room }), {
      db: db.asFirestore(),
      appUrl: "https://other.test",
      doorSecret: "s",
      now: () => NOW,
    });
    expect((result as { url: string }).url).toMatch(/^https:\/\/other\.test\/r\/o1\/r1\?t=p/);
  });
});
