/**
 * What a door display shows changing on the minute, with nobody touching the room.
 *
 * Every minute Board gives back rooms nobody checked in to, and tells the frames on the doors of
 * rooms where a meeting has just started or ended, since nothing is written then that would tell
 * them otherwise. Cloud Scheduler runs this in production; the suite runs it on demand, as the
 * emulator does nothing on a schedule.
 */
import { type Booking } from "@blotch/model";

import {
  newBlotchFrame,
  readDisplay,
  statusAt,
  waitForNextPushWindow,
  waitForPush,
} from "../emulator/blotch-frame";
import { readDocument } from "../emulator/firestore";
import { runScheduledFunction, waitUntilPassed } from "../emulator/scheduler";
import { bookRoom, createDisplayKey, roomOf, seedOffice } from "../emulator/seed-office";
import { expect, PUSH_TIMEOUT, test, TRIGGER_TIMEOUT } from "../fixtures/test-fixtures";

const MINUTE = 60_000;

test.describe("Door displays on the minute", () => {
  test.beforeEach(() => test.setTimeout(3 * PUSH_TIMEOUT));

  test("gives the room back when nobody checks in, and clears it from the door", async ({
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid, {
      rooms: [
        {
          name: "Thames",
          checkIn: { required: true, releaseAfterMinutes: 1, opensMinutesBefore: 5 },
        },
      ],
    });
    const room = roomOf(office);
    const { key } = await createDisplayKey(request, testUser, room);
    const frame = newBlotchFrame();
    await readDisplay(request, key, frame);

    await waitForNextPushWindow();
    // Started two minutes ago, so its one minute to check in is already up.
    const booked = Date.now();
    const bookingId = await bookRoom(request, testUser, room, {
      title: "No-show",
      start: booked - 2 * MINUTE,
      end: booked + 30 * MINUTE,
    });
    await waitForPush(request, frame, { since: booked, timeout: PUSH_TIMEOUT });
    const before = await readDisplay(request, key, frame);
    expect(before.bookings).toEqual([expect.objectContaining({ checkedIn: false })]);
    expect(statusAt(before)).toBe("busy");

    await waitForNextPushWindow();
    const since = Date.now();
    await runScheduledFunction(request, "roomsMinuteTick");

    await expect
      .poll(
        async () =>
          (await readDocument<Booking>(request, `offices/${room.officeId}/bookings/${bookingId}`))
            ?.status,
        { timeout: TRIGGER_TIMEOUT },
      )
      .toBe("released");
    await waitForPush(request, frame, { since, timeout: PUSH_TIMEOUT });
    const after = await readDisplay(request, key, frame);
    expect(after.bookings).toEqual([]);
    expect(statusAt(after)).toBe("free");
  });

  test("tells the frame when a meeting starts, though nothing about the room was written", async ({
    request,
    testUser,
  }) => {
    const office = await seedOffice(request, testUser.uid);
    const room = roomOf(office);
    const { key } = await createDisplayKey(request, testUser, room);
    const frame = newBlotchFrame();
    await readDisplay(request, key, frame);

    await waitForNextPushWindow();
    const booked = Date.now();
    const start = booked + 30_000;
    await bookRoom(request, testUser, room, {
      title: "Kick-off",
      start,
      end: start + 30 * MINUTE,
    });
    expect(statusAt(await readDisplay(request, key, frame))).toBe("free");
    await waitForPush(request, frame, { since: booked, timeout: PUSH_TIMEOUT });

    // Once the meeting has started, and in a window of its own, the next tick is the only thing
    // that can push.
    await waitUntilPassed(start);
    await waitForNextPushWindow();
    const since = Date.now();
    await runScheduledFunction(request, "roomsMinuteTick");

    await waitForPush(request, frame, { since, timeout: PUSH_TIMEOUT });
    expect(statusAt(await readDisplay(request, key, frame))).toBe("busy");
  });
});
