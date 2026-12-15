/**
 * The room display API, read the way Blotch's Board Room widget reads it on a frame by a meeting
 * room's door.
 *
 * Blotch builds against this contract and ships the widget on its own schedule, so every field
 * the widget draws from, every error code it acts on, and the caching and cross-origin headers it
 * relies on are pinned here against the real functions, through the Hosting rewrite production
 * serves them on.
 */
import { DEMO_DISPLAY_KEY, type RoomApiError, type RoomDisplayPayload } from "@blotch/model";

import { BLOTCH_LIVE_TEST_URL, HOSTING_URL } from "../emulator/constants";
import { deleteDocumentTree } from "../emulator/firestore";
import {
  DISPLAY_URL,
  fetchDisplay,
  frameHooksOf,
  newBlotchFrame,
  readDisplay,
  statusAt,
} from "../emulator/blotch-frame";
import { seedBoard } from "../emulator/seed-board";
import {
  bookRoom,
  createDisplayKey,
  roomOf,
  roomsAdmin,
  roomsBooking,
  seedOffice,
} from "../emulator/seed-office";
import { expect, test, TRIGGER_TIMEOUT } from "../fixtures/test-fixtures";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test.describe("Room display API", () => {
  test("serves a room's schedule to the widget holding its display key", async ({
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid, {
      timeZone: "Europe/London",
      rooms: [
        {
          name: "Thames",
          capacity: 8,
          privacy: "full",
          checkIn: { required: true, releaseAfterMinutes: 10, opensMinutesBefore: 5 },
        },
      ],
    });
    const room = roomOf(office);
    const { key } = await createDisplayKey(request, testUser, room);
    const start = Date.now() + HOUR;
    const end = start + 30 * MINUTE;
    await bookRoom(request, testUser, room, { title: "Quarterly planning", start, end });

    const response = await fetchDisplay(request, key);

    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("application/json");
    const payload = (await response.json()) as RoomDisplayPayload;
    expect(payload).toMatchObject({
      v: 1,
      room: { name: "Thames", timeZone: "Europe/London", capacity: 8, checkInRequired: true },
      bookings: [
        {
          start,
          end,
          title: "Quarterly planning",
          organizer: testUser.name,
          checkedIn: false,
          checkInDeadline: start + 10 * MINUTE,
          agenda: [],
        },
      ],
    });
    // From an hour back, so a meeting that just ended still shows, to at least a day ahead.
    expect(payload.window.start).toBe(payload.generatedAt - HOUR);
    expect(payload.window.end).toBeGreaterThanOrEqual(payload.generatedAt + 24 * HOUR);

    // The timeline spells out each stretch, so the widget redraws on time between fetches.
    expect(statusAt(payload)).toBe("free");
    expect(statusAt(payload, start)).toBe("check-in");
    expect(statusAt(payload, start + 10 * MINUTE)).toBe("busy");
    expect(statusAt(payload, end)).toBe("free");

    // The QR code the widget draws leads to the room's walk-up page, with today's door token.
    const actionUrl = new URL(payload.actionUrl);
    expect(actionUrl.origin).toBe(HOSTING_URL);
    expect(actionUrl.pathname).toBe(`/r/${room.officeId}/${room.roomId}`);
    expect(actionUrl.searchParams.get("t")).toMatch(/^d/);

    // At most until the next midnight UTC, when that token changes.
    expect(payload.refreshAfterSeconds).toBeGreaterThan(0);
    expect(payload.refreshAfterSeconds).toBeLessThanOrEqual(6 * 60 * 60);
  });

  test("shows each meeting only as far as the room's privacy setting allows", async ({
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid, {
      rooms: [
        { name: "Open Room", privacy: "full" },
        { name: "Discreet Room", privacy: "organizer" },
        { name: "Private Room", privacy: "busy" },
      ],
    });
    const board = await seedBoard(request, testUser.uid, {
      lists: [{ title: "To Do", tasks: [{ title: "Hiring plan" }, { title: "Budget review" }] }],
    });
    const agendaTaskIds = board.lists[0]?.tasks.map(({ id }) => id) ?? [];
    const start = Date.now() + HOUR;

    const payloads = await Promise.all(
      office.rooms.map(async (_, index) => {
        const room = roomOf(office, index);
        const bookingId = await bookRoom(request, testUser, room, {
          title: "Leadership sync",
          start,
          end: start + 30 * MINUTE,
        });
        await roomsBooking(request, testUser, {
          action: "setAgenda",
          officeId: room.officeId,
          bookingId,
          agenda: { boardId: board.boardId, taskIds: agendaTaskIds, showOnDisplay: true },
        });
        const { key } = await createDisplayKey(request, testUser, room);
        return readDisplay(request, key);
      }),
    );

    const [full, organizer, busy] = payloads.map((payload) => payload.bookings[0]);
    expect(full).toMatchObject({
      title: "Leadership sync",
      organizer: testUser.name,
      agenda: ["Hiring plan", "Budget review"],
    });
    expect(organizer).toMatchObject({ title: null, organizer: testUser.name, agenda: [] });
    expect(busy).toMatchObject({ title: null, organizer: null, agenda: [] });
  });

  test("answers a widget that has the latest schedule with Not Modified, until the room changes", async ({
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid);
    const room = roomOf(office);
    const { key } = await createDisplayKey(request, testUser, room);

    const first = await fetchDisplay(request, key);
    const etag = first.headers()["etag"];
    expect(etag).toMatch(/^W\/".+"$/);
    expect(first.headers()["cache-control"]).toBe("private, max-age=30");

    const unchanged = await fetchDisplay(request, key, undefined, { "If-None-Match": etag ?? "" });
    expect(unchanged.status()).toBe(304);
    expect(await unchanged.body()).toHaveLength(0);

    const start = Date.now() + HOUR;
    await bookRoom(request, testUser, room, { start, end: start + 30 * MINUTE });

    const changed = await fetchDisplay(request, key, undefined, { "If-None-Match": etag ?? "" });
    expect(changed.status()).toBe(200);
    expect(changed.headers()["etag"]).not.toBe(etag);
    expect(((await changed.json()) as RoomDisplayPayload).bookings).toHaveLength(1);
  });

  test("refuses a key that was revoked, or never existed, with invalid_key", async ({
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid);
    const room = roomOf(office);
    const revoked = await createDisplayKey(request, testUser, room, "Old frame");
    const kept = await createDisplayKey(request, testUser, room, "New frame");
    await expect.poll(async () => (await fetchDisplay(request, revoked.key)).status()).toBe(200);

    await roomsAdmin(request, testUser, {
      action: "revokeDisplayKey",
      ...room,
      keyId: revoked.keyId,
    });

    // The widget can't see the status, so the reason is in the body, and the widget gives up
    // on a key it names as invalid rather than retrying.
    const refused = await fetchDisplay(request, revoked.key);
    expect(refused.status()).toBe(401);
    expect(((await refused.json()) as RoomApiError).error.code).toBe("invalid_key");
    expect(refused.headers()["cache-control"]).toBe("no-store");

    // The room's other keys go on working.
    expect((await fetchDisplay(request, kept.key)).status()).toBe(200);

    for (const key of ["bdk_never-issued", "not-a-display-key", ""]) {
      const response = await fetchDisplay(request, key);
      expect(response.status(), `key "${key}"`).toBe(401);
      expect(((await response.json()) as RoomApiError).error.code).toBe("invalid_key");
    }
  });

  test("forgets a deleted room's keys and frames, so its displays stop reading it", async ({
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid);
    const room = roomOf(office);
    const { key } = await createDisplayKey(request, testUser, room);
    const frame = newBlotchFrame();
    await readDisplay(request, key, frame);
    expect(await frameHooksOf(request, room)).toEqual([frame.hookUrl]);

    await deleteDocumentTree(request, `offices/${room.officeId}/rooms/${room.roomId}`);

    // The room is gone straight away, and its key and push address once the clean-up has run.
    await expect
      .poll(async () => ((await (await fetchDisplay(request, key)).json()) as RoomApiError).error, {
        timeout: TRIGGER_TIMEOUT,
      })
      .toMatchObject({ code: "invalid_key" });
    await expect.poll(() => frameHooksOf(request, room), { timeout: TRIGGER_TIMEOUT }).toEqual([]);
  });

  test("serves made-up bookings for the demo key, for widget previews with no room", async ({
    request,
  }) => {
    const payload = await readDisplay(request, DEMO_DISPLAY_KEY);

    expect(payload.room).toEqual({
      name: "Demo room",
      timeZone: "UTC",
      capacity: 8,
      checkInRequired: false,
    });
    expect(payload.bookings.length).toBeGreaterThan(0);
    expect(payload.actionUrl).toBe(HOSTING_URL);
  });

  test("lets a widget in a browser on another origin read it", async ({
    page,
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid, { rooms: [{ name: "Garden Room" }] });
    const { key } = await createDisplayKey(request, testUser, roomOf(office));
    const frame = newBlotchFrame();
    // Any origin other than the app's: the Blotch stand-in's is one the stack already serves.
    await page.goto(`${BLOTCH_LIVE_TEST_URL}/__test/health`);

    // The key and hook headers make the browser ask first, so this passes only if the preflight
    // allows them, and reads the ETag only if it is exposed to scripts.
    const result = await page.evaluate(
      async ({ url, key, hookUrl }) => {
        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${key}`, "X-Blotch-Hook-Url": hookUrl },
        });
        const body = (await response.json()) as { room: { name: string } };
        return {
          status: response.status,
          etag: response.headers.get("etag"),
          name: body.room.name,
        };
      },
      { url: DISPLAY_URL, key, hookUrl: frame.hookUrl },
    );

    expect(result).toMatchObject({ status: 200, name: "Garden Room" });
    expect(result.etag).toMatch(/^W\/".+"$/);
  });
});
