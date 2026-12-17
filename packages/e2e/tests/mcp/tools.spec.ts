/**
 * What a connected AI app can do through Board's MCP server: read the person's boards, work on
 * their tasks, and book their offices' meeting rooms, each as the person who connected it, and
 * nothing of anyone else's.
 *
 * Every change is checked where it lands, in Firestore, so a tool that answers well but writes the
 * wrong thing fails here. One of them is also watched arriving on the person's open board, which is
 * the point of connecting an assistant: what it does shows up where the team works.
 */
import { type Page } from "@playwright/test";

import { type TestUser } from "../emulator/accounts";
import { queryDocuments, readDocument } from "../emulator/firestore";
import { seedBoard } from "../emulator/seed-board";
import { seedOffice } from "../emulator/seed-office";
import { expect, test } from "../fixtures/test-fixtures";
import { callTool, callToolOk, initialize, rpc } from "./mcp-client";
import { connectApp } from "./oauth-client";

/**
 * Connects an app as `person` and resolves to its access token, ready for tool calls.
 */
async function tokenFor(
  request: Parameters<typeof connectApp>[0],
  person: TestUser,
): Promise<string> {
  const { tokens } = await connectApp(request, person);
  await initialize(request, tokens.access_token);
  return tokens.access_token;
}

/**
 * The column of the open board that holds the list with this title.
 */
const listColumn = (page: Page, title: string) =>
  page
    .locator("app-list-column")
    .filter({ has: page.getByRole("button", { name: `Rename list ${title}`, exact: true }) });

/**
 * A whole hour two days ahead, in UTC, as an ISO date-time, for a booking that is clear of now.
 */
function hourAhead(offsetHours: number): string {
  const start = new Date();
  start.setUTCDate(start.getUTCDate() + 2);
  start.setUTCHours(10 + offsetHours, 0, 0, 0);
  return start.toISOString();
}

test.describe("MCP - Tools", () => {
  test("introduces Board and offers its board and room tools", async ({ request, testUser }) => {
    const { tokens } = await connectApp(request, testUser);

    const session = await initialize(request, tokens.access_token);
    expect(session.serverInfo).toMatchObject({ name: "board", title: "Board" });
    expect(session.instructions).toContain("Board is a kanban app.");
    expect(session.capabilities).toHaveProperty("tools");

    const { tools } = await rpc<{ tools: { name: string }[] }>(
      request,
      tokens.access_token,
      "tools/list",
    );
    expect(tools.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "get_current_user",
        "list_boards",
        "get_board",
        "create_task",
        "update_task",
        "move_task",
        "add_comment",
        "list_offices",
        "find_free_room",
        "book_room",
        "cancel_booking",
      ]),
    );
  });

  test("reads the person's boards, their lists and their tasks", async ({
    request,
    testUser,
    teammate,
  }) => {
    const own = await seedBoard(request, testUser.uid, {
      title: "Launch plan",
      lists: [{ title: "To Do", tasks: [{ title: "Draft the announcement" }] }, { title: "Done" }],
    });
    const shared = await seedBoard(request, teammate.uid, {
      title: "Team rota",
      collaborators: [testUser.uid],
    });
    const token = await tokenFor(request, testUser);

    expect(await callToolOk(request, token, "get_current_user")).toEqual({
      id: testUser.uid,
      name: testUser.name,
      email: testUser.email,
    });

    const { boards } = await callToolOk<{ boards: { id: string; title: string; role: string }[] }>(
      request,
      token,
      "list_boards",
    );
    expect(boards).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: own.boardId, title: "Launch plan", role: "owner" }),
        expect.objectContaining({ id: shared.boardId, title: "Team rota" }),
      ]),
    );
    expect(boards).toHaveLength(2);

    const board = await callToolOk<{
      lists: { title: string; tasks: { id: string; title: string }[] }[];
    }>(request, token, "get_board", { boardId: own.boardId });
    expect(board.lists).toEqual([
      expect.objectContaining({
        title: "To Do",
        tasks: [expect.objectContaining({ title: "Draft the announcement" })],
      }),
      expect.objectContaining({ title: "Done", tasks: [] }),
    ]);
  });

  test("creates, edits, assigns, labels, moves and comments on a task as the person", async ({
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, {
      labels: [{ name: "Urgent", color: "#F59E0B", emoji: "⚡" }],
    });
    const token = await tokenFor(request, testUser);
    const [toDo, , done] = board.lists;

    const created = await callToolOk<{ task: { id: string } }>(request, token, "create_task", {
      boardId: board.boardId,
      title: "Book the venue",
      list: "To Do",
      dueDate: "2030-03-14",
    });
    const taskId = created.task.id;
    const taskPath = `boards/${board.boardId}/tasks/${taskId}`;
    expect(await readDocument(request, taskPath)).toMatchObject({
      title: "Book the venue",
      listId: toDo?.id,
      createdBy: testUser.uid,
      archive: false,
    });

    await callToolOk(request, token, "update_task", {
      boardId: board.boardId,
      taskId,
      title: "Book the venue for the launch",
      description: "Somewhere near the station.",
    });
    await callToolOk(request, token, "assign_task", {
      boardId: board.boardId,
      taskId,
      add: ["me"],
    });
    await callToolOk(request, token, "label_task", {
      boardId: board.boardId,
      taskId,
      add: ["Urgent"],
    });
    await callToolOk(request, token, "move_task", { boardId: board.boardId, taskId, list: "Done" });
    await callToolOk(request, token, "add_comment", {
      boardId: board.boardId,
      taskId,
      text: "Confirmed with the venue.",
    });

    expect(await readDocument(request, taskPath)).toMatchObject({
      title: "Book the venue for the launch",
      // Kept as HTML, as the app's editor keeps a description someone types.
      description: "<p>Somewhere near the station.</p>",
      assignedTo: [testUser.uid],
      labelIds: [board.labels[0]?.id],
      listId: done?.id,
      commentCount: 1,
    });
    const comments = await queryDocuments<{ text: string; authorId: string }>(
      request,
      "comments",
      [{ fieldPath: "authorId", op: "EQUAL", value: testUser.uid }],
      { parent: taskPath },
    );
    expect(comments.map(({ data }) => data)).toEqual([
      expect.objectContaining({ text: "Confirmed with the venue.", authorId: testUser.uid }),
    ]);
    // The task's history records the move as the person's, as it would one made in the app.
    const moves = await queryDocuments<{ userId: string }>(
      request,
      "history",
      [{ fieldPath: "action", op: "EQUAL", value: "moved" }],
      { parent: taskPath },
    );
    expect(moves.map(({ data }) => data.userId)).toEqual([testUser.uid]);
  });

  test("shows what an app does on the person's open board straight away", async ({
    authenticatedPage: page,
    request,
    testUser,
  }) => {
    const board = await seedBoard(request, testUser.uid, { title: "Launch plan" });
    const token = await tokenFor(request, testUser);
    await page.goto(`/board/${board.boardId}`);
    await expect(listColumn(page, "To Do")).toBeVisible();

    const { task } = await callToolOk<{ task: { id: string } }>(request, token, "create_task", {
      boardId: board.boardId,
      title: "Written by the assistant",
      list: "To Do",
    });
    await expect(listColumn(page, "To Do").getByText("Written by the assistant")).toBeVisible();

    await callToolOk(request, token, "move_task", {
      boardId: board.boardId,
      taskId: task.id,
      list: "Done",
    });
    await expect(listColumn(page, "Done").getByText("Written by the assistant")).toBeVisible();
    await expect(listColumn(page, "To Do").getByText("Written by the assistant")).toHaveCount(0);
  });

  test("reaches only the boards of the person who connected it", async ({
    request,
    testUser,
    intruder,
  }) => {
    const theirs = await seedBoard(request, intruder.uid, {
      title: "Private plans",
      lists: [{ title: "To Do", tasks: [{ title: "Keep this quiet" }] }],
    });
    const token = await tokenFor(request, testUser);

    const { boards } = await callToolOk<{ boards: { id: string }[] }>(
      request,
      token,
      "list_boards",
    );
    expect(boards.map(({ id }) => id)).not.toContain(theirs.boardId);

    const read = await callTool(request, token, "get_board", { boardId: theirs.boardId });
    expect(read).toMatchObject({ isError: true });
    expect(read.isError && read.message).toContain("not found or you don't have access");
    expect(JSON.stringify(read)).not.toContain("Keep this quiet");

    const taskId = theirs.lists[0]?.tasks[0]?.id;
    const writes = await Promise.all([
      callTool(request, token, "create_task", { boardId: theirs.boardId, title: "Planted" }),
      callTool(request, token, "update_task", {
        boardId: theirs.boardId,
        taskId,
        title: "Changed",
      }),
      callTool(request, token, "add_comment", { boardId: theirs.boardId, taskId, text: "Hello" }),
      callTool(request, token, "delete_task", { boardId: theirs.boardId, taskId }),
    ]);
    for (const write of writes) expect(write).toMatchObject({ isError: true });

    expect(await readDocument(request, `boards/${theirs.boardId}/tasks/${taskId}`)).toMatchObject({
      title: "Keep this quiet",
      commentCount: 0,
    });
    const planted = await queryDocuments(
      request,
      "tasks",
      [{ fieldPath: "title", op: "EQUAL", value: "Planted" }],
      { parent: `boards/${theirs.boardId}` },
    );
    expect(planted).toEqual([]);
  });

  test("finds, books and cancels a meeting room in the person's office", async ({
    request,
    testUser,
    intruder,
  }) => {
    const office = await seedOffice(request, testUser.uid, {
      name: "Harbour Office",
      rooms: [{ name: "Lighthouse", capacity: 8, amenities: ["display"] }],
    });
    const otherOffice = await seedOffice(request, intruder.uid, { name: "Someone Else's Office" });
    const token = await tokenFor(request, testUser);
    const slot = { start: hourAhead(0), end: hourAhead(1) };

    const { offices } = await callToolOk<{ offices: { id: string; canBook: boolean }[] }>(
      request,
      token,
      "list_offices",
    );
    // Only the offices of the person's own organizations.
    expect(offices).toEqual([
      expect.objectContaining({ id: office.officeId, canBook: true, canManageRooms: true }),
    ]);

    const free = await callToolOk<{ rooms: { name: string }[] }>(request, token, "find_free_room", {
      ...slot,
      capacity: 6,
      amenities: ["display"],
    });
    expect(free.rooms.map(({ name }) => name)).toEqual(["Lighthouse"]);

    const { booking } = await callToolOk<{ booking: { id: string } }>(request, token, "book_room", {
      officeId: office.officeId,
      room: "Lighthouse",
      ...slot,
      title: "Launch review",
    });
    const bookingPath = `offices/${office.officeId}/bookings/${booking.id}`;
    expect(await readDocument(request, bookingPath)).toMatchObject({
      roomId: office.rooms[0]?.roomId,
      title: "Launch review",
      status: "confirmed",
      source: "board",
      createdBy: testUser.uid,
      organizer: expect.objectContaining({ uid: testUser.uid }),
      start: new Date(slot.start),
      end: new Date(slot.end),
    });

    const taken = await callToolOk<{ rooms: unknown[] }>(request, token, "find_free_room", slot);
    expect(taken.rooms).toEqual([]);
    const clash = await callTool(request, token, "book_room", {
      officeId: office.officeId,
      room: "Lighthouse",
      ...slot,
    });
    expect(clash).toMatchObject({ isError: true });

    await callToolOk(request, token, "cancel_booking", {
      officeId: office.officeId,
      bookingId: booking.id,
    });
    expect(await readDocument(request, bookingPath)).toMatchObject({ status: "cancelled" });

    // Another person's office is out of reach.
    const elsewhere = await callTool(request, token, "book_room", {
      officeId: otherOffice.officeId,
      room: "Focus Room",
      ...slot,
    });
    expect(elsewhere).toMatchObject({ isError: true });
    const theirBookings = await queryDocuments(
      request,
      "bookings",
      [{ fieldPath: "createdBy", op: "EQUAL", value: testUser.uid }],
      { parent: `offices/${otherOffice.officeId}` },
    );
    expect(theirBookings).toEqual([]);
  });
});
