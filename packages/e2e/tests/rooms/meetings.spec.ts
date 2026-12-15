/**
 * Where meeting rooms meet boards: a booking's agenda is a set of tasks picked from a board, shown
 * on the meeting for everyone in the office, and a meeting's action items become new tasks on a
 * board of the organizer's choosing, linked from the meeting.
 */
import { type Task } from "@blotch/model";
import { type Page } from "@playwright/test";

import { queryDocuments, readDocument } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { bookRoom, type RoomRef, seedOffice } from "../emulator/seed-office";
import { expect, test } from "../fixtures/test-fixtures";
import { getDialog, uniqueName } from "../fixtures/util";
import {
  midMorningTimeZone,
  MINUTE,
  quarterHourFromNow,
  type StoredBooking,
} from "./rooms-helpers";

/**
 * The booking's entry in the room's list for the day.
 */
async function bookingInList(page: Page, title: string) {
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "List" }).click();
  return page.getByRole("list", { name: "Bookings" }).getByRole("listitem").filter({
    hasText: title,
  });
}

/**
 * Picks an option from one of the dialog's selects, by the select's label.
 */
async function choose(page: Page, label: string, option: string) {
  await getDialog(page).getByRole("combobox", { name: label }).click();
  await page
    .locator('[data-state="open"]')
    .getByRole("option", { name: option, exact: true })
    .click();
}

test.describe("Meetings and boards", () => {
  test("sets a meeting's agenda from a board's tasks", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      title: uniqueName("Planning board"),
      lists: [
        { title: "To Do", tasks: [{ title: "Budget" }, { title: "Hiring" }] },
        { title: "Doing", tasks: [{ title: "Roadmap" }] },
        { title: "Done" },
      ],
    });
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, {
      timeZone,
      rooms: [{ name: "Focus Room", privacy: "full" }],
    });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    const start = quarterHourFromNow(120);
    const bookingId = await bookRoom(request, testUser, room, {
      title: "Quarterly review",
      start,
      end: start + 60 * MINUTE,
    });
    await page.goto(`/rooms/${office.officeId}/${room.roomId}`);

    const item = await bookingInList(page, "Quarterly review");
    await item.getByRole("button", { name: "Agenda" }).click();
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "Agenda" })).toBeVisible();
    await choose(page, "Board", board.title);

    // The board's open tasks, grouped by list; an empty list has no group.
    await expect(dialog.getByRole("group", { name: "To Do" })).toBeVisible();
    await expect(dialog.getByRole("group", { name: "Done" })).toHaveCount(0);
    await dialog
      .getByRole("group", { name: "To Do" })
      .getByRole("checkbox", { name: "Budget" })
      .click();
    await dialog
      .getByRole("group", { name: "Doing" })
      .getByRole("checkbox", { name: "Roadmap" })
      .click();
    await expect(dialog.getByText("Tasks (2 of 10)")).toBeVisible();
    await dialog
      .getByRole("checkbox", { name: "Show the agenda on the room's door displays" })
      .click();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();

    const agenda = item.getByRole("list", { name: "Agenda" });
    await expect(agenda.getByRole("listitem")).toHaveText(["Budget", "Roadmap"]);

    const stored = await readDocument<StoredBooking>(
      request,
      `offices/${office.officeId}/bookings/${bookingId}`,
    );
    const [budget, , roadmap] = board.lists.flatMap((list) => list.tasks);
    expect(stored?.agenda).toEqual({
      boardId: board.boardId,
      items: [
        { taskId: budget!.id, title: "Budget" },
        { taskId: roadmap!.id, title: "Roadmap" },
      ],
      showOnDisplay: true,
    });

    // The agenda links to its board.
    await item.getByRole("link", { name: "Open board" }).click();
    await expect(page).toHaveURL(new RegExp(`/board/${board.boardId}$`));
    await expect(page.getByText("Roadmap")).toBeVisible();
  });

  test("turns a meeting's action items into tasks on a board", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      title: uniqueName("Team board"),
      lists: [{ title: "To Do" }, { title: "Follow-ups" }],
    });
    const followUps = board.lists[1]!.id;
    const timeZone = midMorningTimeZone();
    const office = await seedOffice(request, testUser.uid, { timeZone });
    const room: RoomRef = { officeId: office.officeId, roomId: office.rooms[0]!.roomId };
    // Action items are taken once a meeting has begun.
    const bookingId = await bookRoom(request, testUser, room, {
      title: "Customer call",
      start: Date.now(),
      end: Date.now() + 30 * MINUTE,
    });
    await page.goto(`/rooms/${office.officeId}/${room.roomId}`);

    const item = await bookingInList(page, "Customer call");
    await item.getByRole("button", { name: "Action items" }).click();
    const dialog = getDialog(page);
    await expect(dialog.getByRole("heading", { name: "Action items" })).toBeVisible();
    await choose(page, "Board", board.title);
    // The board's first list is picked until another is chosen.
    await expect(dialog.getByRole("combobox", { name: "List" })).toHaveText(/To Do/);
    await choose(page, "List", "Follow-ups");
    await dialog.getByLabel("Action items").fill("Send the notes\n\nBook the venue\n");
    await dialog.getByRole("button", { name: "Add tasks" }).click();
    await expect(dialog).toBeHidden();

    const actionItems = item.getByRole("list", { name: "Action items" });
    await expect(actionItems.getByRole("link")).toHaveText(["Send the notes", "Book the venue"]);

    const tasks = await queryDocuments<Task>(
      request,
      "tasks",
      [{ fieldPath: "listId", op: "EQUAL", value: followUps }],
      { parent: `boards/${board.boardId}` },
    );
    expect(tasks.map(({ data }) => data.title).sort()).toEqual([
      "Book the venue",
      "Send the notes",
    ]);
    for (const { data } of tasks) {
      expect(data.description).toContain("Customer call");
      expect(data.description).toContain("Focus Room");
      expect(data.createdBy).toBe(testUser.uid);
    }
    const stored = await readDocument<StoredBooking>(
      request,
      `offices/${office.officeId}/bookings/${bookingId}`,
    );
    expect(stored?.actionItems).toEqual(
      expect.arrayContaining(
        tasks.map(({ id, data }) => ({ boardId: board.boardId, taskId: id, title: data.title })),
      ),
    );

    // Each links to the board, where the tasks wait in the list chosen.
    await actionItems.getByRole("link", { name: "Book the venue" }).click();
    await expect(page).toHaveURL(new RegExp(`/board/${board.boardId}$`));
    await expect(page.getByText("Send the notes")).toBeVisible();
    await expect(page.getByText("Book the venue")).toBeVisible();
  });
});
