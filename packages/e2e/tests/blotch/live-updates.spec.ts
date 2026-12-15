/**
 * Board telling a Blotch frame to redraw the moment the room on its door changes.
 *
 * A frame reading the room sends the address of its widget on Blotch's push server. Board keeps
 * it, and calls it whenever the room changes, so the frame fetches again straight away instead of
 * on its own timer: the difference between a door that says "Free" while a meeting files in and
 * one that is right. These run the whole path, from the change through the room's trigger and the
 * Cloud Tasks queue to an HTTPS call to the push server, here the Blotch stand-in.
 */
import { createHash } from "node:crypto";

import { expect as baseExpect } from "@playwright/test";

import {
  frameHooksOf,
  newBlotchFrame,
  readDisplay,
  readPushes,
  statusAt,
  waitForNextPushWindow,
  waitForPush,
} from "../emulator/blotch-frame";
import { seedDocuments } from "../emulator/firestore";
import {
  bookRoom,
  createDisplayKey,
  roomOf,
  roomsBooking,
  seedOffice,
} from "../emulator/seed-office";
import { expect, PUSH_TIMEOUT, test } from "../fixtures/test-fixtures";
import { getDialog } from "../fixtures/util";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test.describe("Live updates to Blotch frames", () => {
  // A push lands at the end of the window its change fell in, so a test waiting on several in turn
  // is given time for each.
  test.beforeEach(() => test.setTimeout(4 * PUSH_TIMEOUT));

  test("redraws the door display when someone books the room in Board", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid, {
      rooms: [{ name: "Thames", privacy: "full" }],
    });
    const room = roomOf(office);
    const { key } = await createDisplayKey(request, testUser, room);
    const frame = newBlotchFrame();
    expect((await readDisplay(request, key, frame)).bookings).toEqual([]);
    expect(await frameHooksOf(request, room)).toEqual([frame.hookUrl]);

    await page.goto(`/rooms/${room.officeId}`);
    await waitForNextPushWindow();
    const since = Date.now();
    await page.getByRole("button", { name: "Book Thames" }).click();
    const dialog = getDialog(page);
    await dialog.getByLabel("What's it for?").fill("Design crit");
    await dialog.getByRole("button", { name: "Book", exact: true }).click();
    await expect(dialog).toBeHidden();

    await waitForPush(request, frame, { since, timeout: PUSH_TIMEOUT });
    const { bookings } = await readDisplay(request, key, frame);
    expect(bookings).toEqual([
      expect.objectContaining({ title: "Design crit", organizer: testUser.name }),
    ]);
  });

  test("redraws it as a meeting is extended, ended and cancelled", async ({
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid);
    const room = roomOf(office);
    const { key } = await createDisplayKey(request, testUser, room);
    const frame = newBlotchFrame();
    await readDisplay(request, key, frame);

    await waitForNextPushWindow();
    const now = Date.now();
    const ongoing = await bookRoom(request, testUser, room, {
      title: "Stand-up",
      start: now,
      end: now + 30 * MINUTE,
    });
    const later = await bookRoom(request, testUser, room, {
      title: "Retro",
      start: now + 2 * HOUR,
      end: now + 3 * HOUR,
    });
    await waitForPush(request, frame, { since: now, timeout: PUSH_TIMEOUT });
    let display = await readDisplay(request, key, frame);
    expect(display.bookings).toHaveLength(2);
    expect(statusAt(display)).toBe("busy");

    // Each change is a push of its own.
    const change = async (action: Parameters<typeof roomsBooking>[2]) => {
      await waitForNextPushWindow();
      const since = Date.now();
      await roomsBooking(request, testUser, action);
      await waitForPush(request, frame, { since, timeout: PUSH_TIMEOUT });
      return readDisplay(request, key, frame);
    };

    display = await change({
      action: "extend",
      officeId: room.officeId,
      bookingId: ongoing,
      end: now + 45 * MINUTE,
    });
    expect(display.bookings[0]?.end).toBe(now + 45 * MINUTE);

    display = await change({ action: "end", officeId: room.officeId, bookingId: ongoing });
    expect(statusAt(display)).toBe("free");

    display = await change({ action: "cancel", officeId: room.officeId, bookingId: later });
    expect(display.bookings.filter(({ start }) => start >= now + HOUR)).toEqual([]);
  });

  test("redraws it when an admin changes the room itself", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid, { rooms: [{ name: "Thames" }] });
    const room = roomOf(office);
    const { key } = await createDisplayKey(request, testUser, room);
    const frame = newBlotchFrame();
    await readDisplay(request, key, frame);

    await page.goto(`/rooms/${room.officeId}`);
    await page.getByRole("button", { name: "Edit Thames" }).click();
    const dialog = getDialog(page);
    await dialog.getByLabel("Name").fill("Severn");
    await dialog.getByLabel("Seats").fill("12");
    await waitForNextPushWindow();
    const since = Date.now();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();

    await waitForPush(request, frame, { since, timeout: PUSH_TIMEOUT });
    expect((await readDisplay(request, key, frame)).room).toMatchObject({
      name: "Severn",
      capacity: 12,
    });
  });

  test("pushes to every frame showing the room, and to none showing another", async ({
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid, {
      rooms: [{ name: "Thames" }, { name: "Severn" }],
    });
    const thames = roomOf(office, 0);
    const severn = roomOf(office, 1);
    const [thamesKey, severnKey] = await Promise.all([
      createDisplayKey(request, testUser, thames),
      createDisplayKey(request, testUser, severn),
    ]);
    const byTheDoor = newBlotchFrame();
    const inTheHall = newBlotchFrame();
    const nextDoor = newBlotchFrame();
    await readDisplay(request, thamesKey.key, byTheDoor);
    await readDisplay(request, thamesKey.key, inTheHall);
    await readDisplay(request, severnKey.key, nextDoor);
    baseExpect((await frameHooksOf(request, thames)).sort()).toEqual(
      [byTheDoor.hookUrl, inTheHall.hookUrl].sort(),
    );

    await waitForNextPushWindow();
    const since = Date.now();
    const start = since + HOUR;
    await bookRoom(request, testUser, thames, { start, end: start + 30 * MINUTE });
    await Promise.all([
      waitForPush(request, byTheDoor, { since, timeout: PUSH_TIMEOUT }),
      waitForPush(request, inTheHall, { since, timeout: PUSH_TIMEOUT }),
    ]);

    // A second change, pushed once the first push is over, so a stray push to the other room's
    // frame from the first would have landed by the time the second does.
    await waitForNextPushWindow();
    const again = Date.now();
    await bookRoom(request, testUser, thames, { start: start + HOUR, end: start + 2 * HOUR });
    await waitForPush(request, byTheDoor, { since: again, timeout: PUSH_TIMEOUT });
    expect(await readPushes(request, nextDoor)).toEqual([]);
  });

  test("keeps only push addresses on Blotch's push server, in the shape of a frame's widget", async ({
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid);
    const room = roomOf(office);
    const { key } = await createDisplayKey(request, testUser, room);
    const { deviceUid, installedWidgetUid } = newBlotchFrame();
    const path = `/hook/frame/${deviceUid}/widget/${installedWidgetUid}`;

    // Board calls each address it keeps, so taking any other would let anyone with a display key
    // point Board at an address of their choosing.
    for (const hookUrl of [
      `https://attacker.example${path}`,
      `http://live.blotch.app${path}`,
      `https://live.blotch.app:8443${path}`,
      `https://user:secret@live.blotch.app${path}`,
      `https://live.blotch.app${path}?next=https://attacker.example`,
      `https://live.blotch.app/hook/frame/${deviceUid}`,
      `https://live.blotch.app.attacker.example${path}`,
      "not a url",
    ]) {
      const payload = await readDisplay(request, key, { deviceUid, installedWidgetUid, hookUrl });
      // The display still gets its schedule, and fetches on its own timer.
      expect(payload.room.name, hookUrl).toBe("Focus Room");
    }

    expect(await frameHooksOf(request, room)).toEqual([]);
  });

  test("stops pushing to a frame that has stopped reading the room", async ({
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid);
    const room = roomOf(office);
    const { key } = await createDisplayKey(request, testUser, room);
    const current = newBlotchFrame();
    const retired = newBlotchFrame();
    await readDisplay(request, key, current);
    // A frame last heard from over a day ago, as Board records one, awaiting the TTL that
    // deletes it.
    const lastSeen = Date.now() - 25 * HOUR;
    await seedDocuments(request, {
      [`frameHooks/${createHash("sha256").update(`${room.officeId}/${room.roomId}|${retired.hookUrl}`).digest("hex")}`]:
        {
          ...room,
          url: retired.hookUrl,
          lastSeenAt: new Date(lastSeen),
          expiresAt: new Date(lastSeen + 24 * HOUR),
        },
    });

    // A second change, pushed once the first push is over, so a push to the retired frame from
    // the first would have landed by the time the second does.
    for (const offset of [HOUR, 2 * HOUR]) {
      await waitForNextPushWindow();
      const since = Date.now();
      await bookRoom(request, testUser, room, {
        start: since + offset,
        end: since + offset + 30 * MINUTE,
      });
      await waitForPush(request, current, { since, timeout: PUSH_TIMEOUT });
    }
    expect(await readPushes(request, retired)).toEqual([]);
  });
});
