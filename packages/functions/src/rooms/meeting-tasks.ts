import type { Firestore } from "firebase-admin/firestore";
import {
  MAX_AGENDA_TASKS,
  type AgendaInput,
  type Board,
  type BookingAgenda,
  type MeetingActionItem,
  type Task,
} from "@blotch/model";
import {
  ToolError,
  boardDoc,
  createTasksInList,
  findList,
  isArchivalList,
  loadLists,
  taskDoc,
} from "../mcp/board-data";
import { escapeHtml } from "../mcp/format";
import { RoomsError } from "./errors";
import { boardRole } from "../util/board-access";

// The board side of meetings: agendas made of a board's tasks, and action
// items added to a board as new tasks. Everything here checks the person can
// open the board, since people in the same office needn't share boards.

/** The board, if `uid` can open it: as its owner, a collaborator, or in its organization when it's open to that. */
export async function requireBoardAccess(
  db: Firestore,
  uid: string,
  boardId: string,
): Promise<Board> {
  const snapshot = await boardDoc(db, boardId).get();
  const board = snapshot.exists ? ({ id: snapshot.id, ...snapshot.data() } as Board) : null;
  if (!board || !(await boardRole(db, board, uid))) {
    throw new RoomsError("not-found", "Board not found, or you're not one of its members.");
  }
  return board;
}

/**
 * Checks an agenda's board and tasks, and copies the tasks' titles. An agenda
 * may have no tasks yet: its board is still where action items go.
 */
export async function resolveAgenda(
  db: Firestore,
  uid: string,
  input: AgendaInput,
): Promise<BookingAgenda> {
  const taskIds = [...new Set(input.taskIds)];
  if (taskIds.length > MAX_AGENDA_TASKS) {
    throw new RoomsError(
      "invalid-argument",
      `An agenda can have at most ${MAX_AGENDA_TASKS} tasks.`,
    );
  }
  await requireBoardAccess(db, uid, input.boardId);
  const tasks = boardDoc(db, input.boardId).collection("tasks");
  const snapshots = taskIds.length > 0 ? await db.getAll(...taskIds.map((id) => tasks.doc(id))) : [];
  const items = snapshots.map((snapshot) => {
    if (!snapshot.exists) {
      throw new RoomsError("not-found", "Some of those tasks aren't on the board any more.");
    }
    return { taskId: snapshot.id, title: (snapshot.data() as Task).title };
  });
  return { boardId: input.boardId, items, showOnDisplay: input.showOnDisplay };
}

export type ActionItemTasksInput = {
  boardId: string;
  /** A list's id or name; null for the board's first list that isn't an archive. */
  list: string | null;
  titles: string[];
  /** Where the tasks came from, for their descriptions. */
  meeting: { title: string; roomName: string };
};

/** Adds action items to a board as new tasks, at the bottom of a list. */
export async function createActionItemTasks(
  db: Firestore,
  uid: string,
  input: ActionItemTasksInput,
): Promise<MeetingActionItem[]> {
  const board = await requireBoardAccess(db, uid, input.boardId);
  const lists = await loadLists(db, input.boardId);
  const list = input.list
    ? findList(lists, input.list)
    : lists.find((candidate) => !isArchivalList(board, candidate.id));
  if (!list) {
    throw new RoomsError(
      "not-found",
      input.list
        ? `No list called "${input.list}" on that board.`
        : "That board has no lists to add tasks to yet.",
    );
  }

  const name = input.meeting.title || "Untitled meeting";
  const description = `<p>An action item from “${escapeHtml(name)}” in ${escapeHtml(input.meeting.roomName)}.</p>`;
  try {
    const tasks = await createTasksInList(db, {
      board,
      list,
      uid,
      tasks: input.titles.map((title) => ({
        title,
        description,
        assignedTo: [],
        labelIds: [],
        startDate: null,
        dueDate: null,
        color: null,
      })),
    });
    return tasks.map((task) => ({ boardId: input.boardId, taskId: task.id, title: task.title }));
  } catch (error) {
    // The list is full: a message written for people, like the rooms' own.
    if (error instanceof ToolError) throw new RoomsError("failed-precondition", error.message);
    throw error;
  }
}

/** Takes back the tasks of action items that couldn't be added to their meeting. */
export async function removeActionItemTasks(
  db: Firestore,
  items: MeetingActionItem[],
): Promise<void> {
  const batch = db.batch();
  for (const item of items) batch.delete(taskDoc(db, item.boardId, item.taskId));
  await batch.commit();
}
