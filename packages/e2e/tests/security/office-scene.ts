/**
 * An office with a person in every role, and a booking, for the specs that check what each role
 * may do with it: its owner, an admin, a room manager, a plain member who made the booking, and
 * someone outside it.
 */
import { DEFAULT_ROOM_CHECK_IN, DEFAULT_ROOM_PRIVACY, DEFAULT_ROOM_WALK_UP } from "@blotch/model";

import { createTestUser, type TestUser, withFreshToken } from "../emulator/accounts";
import { deleteDocumentTree } from "../emulator/firestore";
import { bookRoom, seedOffice } from "../emulator/seed-office";
import { test as base } from "../fixtures/test-fixtures";

/**
 * Names only the office carries, so finding any of them on screen means it leaked.
 */
export const OFFICE_NAME = "E2E Private Office";
export const ROOM_NAME = "E2E Private Room";
export const BOOKING_TITLE = "Members' meeting";

export const HOUR = 60 * 60_000;

/**
 * A room as the app writes one, for a test that makes one directly.
 */
export const newRoom = (name: string) => ({
  name,
  capacity: 4,
  floor: null,
  amenities: [],
  order: "z0",
  privacy: DEFAULT_ROOM_PRIVACY,
  checkIn: DEFAULT_ROOM_CHECK_IN,
  walkUp: DEFAULT_ROOM_WALK_UP,
  createdAt: new Date(),
  updatedAt: new Date(),
});

export type OfficeScene = {
  readonly owner: TestUser;
  readonly admin: TestUser;
  readonly roomManager: TestUser;
  /**
   * A plain member, who made the scene's booking.
   */
  readonly member: TestUser;
  readonly outsider: TestUser;
  readonly officeId: string;
  readonly roomId: string;
  readonly bookingId: string;
  readonly office: string;
  readonly room: string;
  readonly booking: string;
};

export const test = base.extend<
  { scene: OfficeScene },
  {
    /**
     * The people who run the office alongside its owner, made once per worker.
     */
    officeStaff: { readonly admin: TestUser; readonly roomManager: TestUser };
  }
>({
  officeStaff: [
    async ({ playwright }, use) => {
      const request = await playwright.request.newContext();
      const [admin, roomManager] = await Promise.all([
        createTestUser(request, { label: "admin", displayName: "Ada Admin" }),
        createTestUser(request, { label: "manager", displayName: "Rory Room-Manager" }),
      ]);
      await request.dispose();
      await use({ admin, roomManager });
    },
    { scope: "worker" },
  ],

  scene: async ({ request, testUser, teammate, intruder, officeStaff }, use) => {
    const [admin, roomManager] = await Promise.all([
      withFreshToken(request, officeStaff.admin),
      withFreshToken(request, officeStaff.roomManager),
    ]);
    const { officeId, rooms } = await seedOffice(request, testUser.uid, {
      name: OFFICE_NAME,
      members: [teammate.uid],
      admins: [admin.uid],
      roomManagers: [roomManager.uid],
      rooms: [{ name: ROOM_NAME }],
    });
    const roomId = rooms[0]?.roomId as string;
    const office = `offices/${officeId}`;
    const start = Date.now() + HOUR;
    const bookingId = await bookRoom(
      request,
      teammate,
      { officeId, roomId },
      { title: BOOKING_TITLE, start, end: start + HOUR },
    );

    await use({
      owner: testUser,
      admin,
      roomManager,
      member: teammate,
      outsider: intruder,
      officeId,
      roomId,
      bookingId,
      office,
      room: `${office}/rooms/${roomId}`,
      booking: `${office}/bookings/${bookingId}`,
    });

    // The admin and room manager are accounts no fixture clears, so the office goes here.
    await deleteDocumentTree(request, office);
  },
});
