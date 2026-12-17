/**
 * Booking a meeting room and looking after the booking: booking from a room's card or its own page,
 * at the time suggested, one picked by hand or a slot clicked on the room's calendar, seeing the
 * booking on the room's calendar and in the day's list, changing and cancelling it, ending a
 * meeting early, extending it, and checking in to one that needs it. A booking that clashes with
 * another is refused, and a member sees other people's bookings only as details.
 *
 * Each office here keeps a time zone in which it is mid-morning, so the meetings booked for the
 * next few hours all fall on the office's today, whenever the suite runs.
 */
import { type Page } from "@playwright/test";

import { bookRoom, type RoomRef, seedOffice } from "../emulator/seed-office";
import { addToOrganization } from "../emulator/seed-organization";
import { expect, test } from "../fixtures/test-fixtures";
import { getDialog } from "../fixtures/util";
import {
  calendarBlock,
  clockTime,
  enterTime,
  holdUntil,
  midMorningTimeZone,
  millis,
  minutesIntoToday,
  MINUTE,
  officeBookings,
  onlyBooking,
  openRoom,
  quarterHourFromNow,
  todayLabel,
} from "./rooms-helpers";

/**
 * Switches a room's page from its week calendar to the day's list of bookings.
 */
async function showList(page: Page) {
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "List" }).click();
  return page.getByRole("list", { name: "Bookings" });
}

test.describe("Bookings", () => {
  test("books a room from its card at the time the app suggests", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, { timeZone });
    await page.goto(`/rooms/${office.officeId}`);

    await page.getByRole("button", { name: "Book Focus Room" }).click();
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "Book Focus Room" })).toBeVisible();
    await expect(dialog.getByText(`Times are in ${timeZone}.`)).toBeVisible();
    // The suggestion is the next free quarter hour, for half an hour.
    const suggestedStart = await dialog.getByLabel("Start time", { exact: true }).inputValue();
    const suggestedEnd = await dialog.getByLabel("End time", { exact: true }).inputValue();
    expect(suggestedStart).toMatch(/^\d{1,2}:\d\d [AP]M$/);

    await dialog.getByLabel("What's it for?").fill("Design review");
    await dialog.getByRole("button", { name: "Book" }).click();
    await expect(dialog).toBeHidden();

    const { data: booking } = await onlyBooking(request, office.officeId);
    const start = millis(booking.start);
    const end = millis(booking.end);
    expect(booking).toMatchObject({
      roomId: office.rooms[0]!.roomId,
      title: "Design review",
      status: "confirmed",
      source: "board",
      organizer: { uid: testUser.uid, name: testUser.name, email: testUser.email },
      checkInDeadline: null,
    });
    expect([clockTime(start, timeZone), clockTime(end, timeZone)]).toEqual([
      suggestedStart,
      suggestedEnd,
    ]);
    expect(end - start).toBe(30 * MINUTE);

    // The room's page shows it on the calendar.
    await page.getByRole("link", { name: "Focus Room" }).click();
    await expect(page.getByRole("heading", { name: "Focus Room", level: 1 })).toBeVisible();
    await expect(calendarBlock(page, "Design review")).toHaveAccessibleName(
      `Design review, ${clockTime(start, timeZone)} – ${clockTime(end, timeZone)}, booked by ${testUser.name}`,
    );
  });

  test("books a time picked by hand, and lists it in the room's day", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, { timeZone });
    const { roomId } = office.rooms[0]!;
    await page.goto(`/rooms/${office.officeId}/${roomId}`);

    const start = quarterHourFromNow(120);
    const end = start + 45 * MINUTE;
    await page.getByRole("button", { name: "Book", exact: true }).click();
    const dialog = getDialog(page);
    await dialog.getByLabel("What's it for?").fill("Sprint planning");
    await enterTime(dialog.getByLabel("Start time", { exact: true }), start, timeZone);
    await enterTime(dialog.getByLabel("End time", { exact: true }), end, timeZone);
    await dialog.getByRole("button", { name: "Book" }).click();
    await expect(dialog).toBeHidden();

    const bookings = await showList(page);
    const item = bookings.getByRole("listitem").filter({ hasText: "Sprint planning" });
    await expect(item).toContainText(`${clockTime(start, timeZone)} – ${clockTime(end, timeZone)}`);
    await expect(item).toContainText(`Booked by ${testUser.name}`);

    const { data: booking } = await onlyBooking(request, office.officeId);
    expect([millis(booking.start), millis(booking.end)]).toEqual([start, end]);
  });

  test("lists who's coming and an agenda, for everyone who opens the booking", async ({
    authenticatedPage: page,
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const timeZone = midMorningTimeZone();
    await addToOrganization(request, testUser.uid, teammate.uid);
    const office = await seedOffice(request, testUser.uid, { timeZone });
    const { roomId } = office.rooms[0]!;
    await page.goto(`/rooms/${office.officeId}/${roomId}`);

    await page.getByRole("button", { name: "Book", exact: true }).click();
    const dialog = getDialog(page);
    await dialog.getByLabel("What's it for?").fill("Quarterly review");
    // People in the organization by name; anyone else by address, marked as from outside it. The
    // list opens outside the dialog.
    const attendees = dialog.getByLabel("Attendees");
    await attendees.fill("Tess");
    await page.getByRole("option", { name: new RegExp(teammate.name) }).click();
    await attendees.fill("Guest@Example.com");
    await page.getByRole("option", { name: "Add guest@example.com External" }).click();
    await dialog.getByLabel("Description").fill("## Agenda\n\n- Numbers\n- **Hiring**");
    await dialog.getByRole("button", { name: "Book" }).click();
    await expect(dialog).toBeHidden();

    const { data: booking } = await onlyBooking(request, office.officeId);
    expect(booking).toMatchObject({
      title: "Quarterly review",
      description: "## Agenda\n\n- Numbers\n- **Hiring**",
      attendees: [
        { uid: teammate.uid, name: teammate.name, email: teammate.email },
        { uid: null, name: "guest@example.com", email: "guest@example.com" },
      ],
    });

    // A member who can't change it sees who's coming, and the agenda as Markdown.
    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/rooms/${office.officeId}/${roomId}`);
    await calendarBlock(teammatePage, "Quarterly review").click();
    const details = getDialog(teammatePage);
    await expect(
      details.getByRole("region", { name: "Attendees" }).getByRole("listitem"),
    ).toHaveText([teammate.name, "guest@example.com External"]);
    const agenda = details.getByRole("region", { name: "Description" });
    await expect(agenda.getByRole("heading", { name: "Agenda" })).toBeVisible();
    await expect(agenda.locator("strong")).toHaveText("Hiring");

    // The organizer takes the guest off.
    await calendarBlock(page, "Quarterly review").click();
    await expect(dialog.getByRole("heading", { name: "Edit booking" })).toBeVisible();
    await dialog.getByRole("button", { name: "Remove guest@example.com" }).click();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect
      .poll(async () => (await onlyBooking(request, office.officeId)).data.attendees)
      .toEqual([{ uid: teammate.uid, name: teammate.name, email: teammate.email }]);
  });

  test("books a slot clicked on the room's calendar", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, { timeZone });
    const { roomId } = office.rooms[0]!;
    await openRoom(page, office.officeId, roomId);

    // Today's column, clicked inside the quarter hour two hours from now.
    const start = quarterHourFromNow(120);
    const column = page.getByRole("group", { name: todayLabel(timeZone) });
    const { width } = (await column.boundingBox())!;
    await column.click({
      position: { x: width / 2, y: minutesIntoToday(start + 7 * MINUTE, timeZone) * 0.8 },
    });

    // The click that picked the slot doesn't count as one outside the form, so the form stays open.
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "Book Focus Room" })).toBeVisible();
    await expect(dialog.getByLabel("Start time", { exact: true })).toHaveValue(
      clockTime(start, timeZone),
    );
    await expect(dialog.getByLabel("End time", { exact: true })).toHaveValue(
      clockTime(start + 30 * MINUTE, timeZone),
    );
    await dialog.getByLabel("What's it for?").fill("Design sync");
    await dialog.getByRole("button", { name: "Book" }).click();
    await expect(dialog).toBeHidden();

    await expect(calendarBlock(page, "Design sync")).toBeVisible();
    const { data: booking } = await onlyBooking(request, office.officeId);
    expect([millis(booking.start), millis(booking.end)]).toEqual([start, start + 30 * MINUTE]);
  });

  test("refuses a booking that clashes with another", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, { timeZone });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    const taken = quarterHourFromNow(120);
    await bookRoom(request, testUser, room, {
      title: "All hands",
      start: taken,
      end: taken + 60 * MINUTE,
    });
    await page.goto(`/rooms/${office.officeId}/${room.roomId}`);
    await expect(calendarBlock(page, "All hands")).toBeVisible();

    await page.getByRole("button", { name: "Book", exact: true }).click();
    const dialog = getDialog(page);
    await dialog.getByLabel("What's it for?").fill("Overlapping chat");
    await enterTime(
      dialog.getByLabel("Start time", { exact: true }),
      taken + 30 * MINUTE,
      timeZone,
    );
    await enterTime(dialog.getByLabel("End time", { exact: true }), taken + 90 * MINUTE, timeZone);
    await dialog.getByRole("button", { name: "Book" }).click();

    await expect(dialog.getByRole("alert")).toHaveText(
      "The room is already booked for part of that time.",
    );
    await expect(dialog).toBeVisible();
    expect(await officeBookings(request, office.officeId)).toHaveLength(1);
  });

  test("changes a booking from the calendar, then cancels it", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, { timeZone });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    const start = quarterHourFromNow(120);
    const bookingId = await bookRoom(request, testUser, room, {
      title: "Retro",
      start,
      end: start + 60 * MINUTE,
    });
    await page.goto(`/rooms/${office.officeId}/${room.roomId}`);

    await calendarBlock(page, "Retro").click();
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "Edit booking" })).toBeVisible();
    await expect(dialog.getByLabel("What's it for?")).toHaveValue("Retro");
    await dialog.getByLabel("What's it for?").fill("Retrospective");
    await enterTime(dialog.getByLabel("End time", { exact: true }), start + 90 * MINUTE, timeZone);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();

    await expect(calendarBlock(page, "Retrospective")).toBeVisible();
    await expect
      .poll(async () => {
        const [stored] = await officeBookings(request, office.officeId);
        return { title: stored?.data.title, end: millis(stored?.data.end) };
      })
      .toEqual({ title: "Retrospective", end: start + 90 * MINUTE });

    await calendarBlock(page, "Retrospective").click();
    await holdUntil(page, dialog.getByRole("button", { name: "Hold to cancel booking" }), () =>
      expect(dialog).toBeHidden(),
    );

    await expect(calendarBlock(page, "Retrospective")).toHaveCount(0);
    const [cancelled] = await officeBookings(request, office.officeId);
    expect(cancelled?.id).toBe(bookingId);
    expect(cancelled?.data.status).toBe("cancelled");
  });

  test("extends a meeting in progress, and ends it early", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, { timeZone });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    const start = Date.now();
    const end = start + 30 * MINUTE;
    await bookRoom(request, testUser, room, { title: "Workshop", start, end });
    await page.goto(`/rooms/${office.officeId}/${room.roomId}`);

    const item = (await showList(page)).getByRole("listitem").filter({ hasText: "Workshop" });
    // A meeting under way can't be cancelled, only ended.
    await expect(item.getByRole("button", { name: "Hold to cancel" })).toHaveCount(0);

    await item.getByRole("button", { name: "Extend 15 min" }).click();
    const extended = end + 15 * MINUTE;
    await expect(item).toContainText(
      `${clockTime(start, timeZone)} – ${clockTime(extended, timeZone)}`,
    );
    expect(millis((await onlyBooking(request, office.officeId)).data.end)).toBe(extended);

    await item.getByRole("button", { name: "End now" }).click();
    await expect(item).toContainText("Ended early");
    await expect(item.getByRole("button", { name: "End now" })).toHaveCount(0);
    const { data: ended } = await onlyBooking(request, office.officeId);
    expect(ended.status).toBe("ended");
    expect(millis(ended.end)).toBeLessThan(extended);

    // The room is free again.
    await expect(page.getByText("Free for the rest of today")).toBeVisible();
  });

  test("checks in to a meeting in a room that gives itself back otherwise", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, {
      timeZone,
      rooms: [
        {
          name: "Focus Room",
          checkIn: { required: true, releaseAfterMinutes: 10, opensMinutesBefore: 5 },
        },
      ],
    });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    const start = Date.now();
    const end = start + 60 * MINUTE;
    await bookRoom(request, testUser, room, { title: "Interview", start, end });

    await page.goto(`/rooms/${office.officeId}`);
    await expect(
      page.getByText(`Check in by ${clockTime(start + 10 * MINUTE, timeZone)}`),
    ).toBeVisible();

    await page.getByRole("link", { name: "Focus Room" }).click();
    const item = (await showList(page)).getByRole("listitem").filter({ hasText: "Interview" });
    await expect(item).toContainText("Needs check-in");
    await item.getByRole("button", { name: "Check in" }).click();

    await expect(item).toContainText("Checked in");
    await expect(item.getByRole("button", { name: "Check in" })).toHaveCount(0);
    await expect(page.getByText(`Busy until ${clockTime(end, timeZone)}`)).toBeVisible();
    const { data: booking } = await onlyBooking(request, office.officeId);
    expect(booking.checkedInAt).toBeInstanceOf(Date);
    expect(booking.checkInDeadline).toBeNull();
  });

  test("shows a member someone else's booking as details, and lets them book their own", async ({
    authenticatedPage: page,
    pageAs,
    request,
    testUser,
    teammate,
  }) => {
    const timeZone = midMorningTimeZone();
    await addToOrganization(request, testUser.uid, teammate.uid);
    const office = await seedOffice(request, testUser.uid, { timeZone });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    const start = quarterHourFromNow(120);
    const end = start + 60 * MINUTE;
    await bookRoom(request, testUser, room, { title: "Board meeting", start, end });

    const teammatePage = await pageAs(teammate);
    await teammatePage.goto(`/rooms/${office.officeId}/${room.roomId}`);
    await calendarBlock(teammatePage, "Board meeting").click();
    const details = getDialog(teammatePage);
    await expect(details.getByRole("heading", { name: "Board meeting" })).toBeVisible();
    await expect(details).toContainText(`Booked by ${testUser.name}`);
    await expect(details).toContainText(
      `${clockTime(start, timeZone)} – ${clockTime(end, timeZone)}`,
    );
    await expect(details.getByRole("button", { name: "Save" })).toHaveCount(0);
    // The footer's Close, beside the corner's close icon of the same name.
    await details.locator("hlm-dialog-footer").getByRole("button", { name: "Close" }).click();
    await expect(details).toBeHidden();

    // Their own booking, at the suggested time, which the owner's meeting leaves free.
    await teammatePage.getByRole("button", { name: "Book", exact: true }).click();
    const booking = getDialog(teammatePage);
    await booking.getByLabel("What's it for?").fill("One to one");
    await booking.getByRole("button", { name: "Book" }).click();
    await expect(booking).toBeHidden();
    await expect(calendarBlock(teammatePage, "One to one")).toBeVisible();

    await expect
      .poll(async () =>
        (await officeBookings(request, office.officeId))
          .map(({ data }) => `${data.title} by ${data.organizer.uid}`)
          .sort(),
      )
      .toEqual([`Board meeting by ${testUser.uid}`, `One to one by ${teammate.uid}`]);

    // The owner looks after everyone's bookings, so sees the member's in their list to change.
    await page.goto(`/rooms/${office.officeId}/${room.roomId}`);
    const theirs = (await showList(page)).getByRole("listitem").filter({ hasText: "One to one" });
    await expect(theirs).toContainText(`Booked by ${teammate.name}`);
    await expect(theirs.getByRole("button", { name: /^(Hold to cancel|End now)$/ })).toBeVisible();
  });
});
