import { FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";
import type { Board, Label, List, Sprint, Task, User } from "@blotch/model";
import { compareOrder, getOrderAtEnd } from "../util/ordering";
import { boardRole, isOpenToOrganization, type BoardRole } from "../util/board-access";

export type { BoardRole } from "../util/board-access";

/**
 * Most active tasks a non-archival list may hold. Mirrors the client's
 * `MAX_TASKS_PER_LIST` (packages/client/src/app/features/board/list-limit.ts).
 */
export const MAX_TASKS_PER_LIST = 20;

export const LIST_FULL_MESSAGE = (title: string) =>
  `The list "${title}" is full (max ${MAX_TASKS_PER_LIST} active tasks). Finish, archive or move some tasks first.`;

const LIST_ROOM_MESSAGE = (title: string, room: number) =>
  `The list "${title}" only has room for ${room} more ${room === 1 ? "task" : "tasks"} (max ${MAX_TASKS_PER_LIST} active tasks). Add fewer, or finish, archive or move some tasks first.`;

/**
 * An error whose message is safe and useful to show the model, which can
 * usually recover (pick another list, fix an id, …). Anything else thrown by a
 * tool is logged and reported generically.
 */
export class ToolError extends Error {}

export type Member = {
  id: string;
  name: string;
  email: string;
  role: BoardRole;
  /** Outside the board's organization, shared the board on its own. Left out for everyone else. */
  external?: true;
};

/** Everything about a board that tools need to validate input and name things. */
export type BoardContext = {
  board: Board;
  lists: List[];
  labels: Label[];
  members: Member[];
};

function withId<T>(snap: { id: string; data(): unknown }): T {
  return { id: snap.id, ...(snap.data() as object) } as T;
}

export function boardDoc(db: Firestore, boardId: string) {
  return db.collection("boards").doc(boardId);
}

export function taskDoc(db: Firestore, boardId: string, taskId: string) {
  return boardDoc(db, boardId).collection("tasks").doc(taskId);
}

/** The organizations the user is in, by id, with their names. */
export async function loadMyOrganizations(
  db: Firestore,
  uid: string,
): Promise<Map<string, string>> {
  const memberships = await db.collectionGroup("members").where("uid", "==", uid).get();
  // Each member document sits in its organization's members collection.
  const refs = memberships.docs.map((doc) => doc.ref.parent.parent!);
  const orgs = refs.length ? await db.getAll(...refs) : [];
  return new Map(
    orgs
      .filter((org) => org.exists)
      .map((org) => [org.id, ((org.data() as { name?: string }).name ?? "") as string]),
  );
}

/** Firestore takes at most this many values in an `in` filter. */
export const IN_LIMIT = 30;

/**
 * Boards the user owns, is shared, or can open as one of their organization's
 * open boards, most recently created first.
 */
export async function listAccessibleBoards(
  db: Firestore,
  uid: string,
  organizations?: Map<string, string>,
): Promise<Board[]> {
  const boards = db.collection("boards");
  const orgIds = [...(organizations ?? (await loadMyOrganizations(db, uid))).keys()];
  const chunks: string[][] = [];
  for (let i = 0; i < orgIds.length; i += IN_LIMIT) chunks.push(orgIds.slice(i, i + IN_LIMIT));
  const [owned, shared, ...open] = await Promise.all([
    boards.where("ownerId", "==", uid).get(),
    boards.where("collaborators", "array-contains", uid).get(),
    ...chunks.map((ids) =>
      boards.where("orgId", "in", ids).where("visibility", "==", "organization").get(),
    ),
  ]);
  const merged = new Map<string, Board>();
  for (const snap of [...open.flatMap((result) => result.docs), ...shared.docs, ...owned.docs]) {
    merged.set(snap.id, withId<Board>(snap));
  }
  return [...merged.values()].sort(
    (a, b) => (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0),
  );
}

/**
 * Load a board the user can access. Missing and forbidden boards get the same
 * message so a guessed id reveals nothing.
 */
export async function requireBoard(
  db: Firestore,
  uid: string,
  boardId: string,
): Promise<Board> {
  const snap = await boardDoc(db, boardId).get();
  const board = snap.exists ? withId<Board>(snap) : null;
  if (!board || !(await boardRole(db, board, uid))) {
    throw new ToolError(
      `Board ${boardId} was not found or you don't have access to it. Use list_boards to see your boards.`,
    );
  }
  return board;
}

async function loadOrdered<T extends { order?: string }>(
  db: Firestore,
  boardId: string,
  collection: "lists" | "labels" | "sprints",
): Promise<T[]> {
  const snap = await boardDoc(db, boardId).collection(collection).get();
  return snap.docs
    .map((doc) => withId<T>(doc))
    .sort((a, b) => compareOrder(a.order, b.order));
}

/**
 * Everyone who can be assigned the board's tasks: its owner, the people it's
 * shared with, and, for a board open to its organization, everyone in that.
 * People from outside the organization are marked `external`.
 */
export async function loadMembers(db: Firestore, board: Board): Promise<Member[]> {
  const orgMemberIds = board.orgId
    ? (
        await db.collection("organizations").doc(board.orgId).collection("members").get()
      ).docs.map((doc) => doc.id)
    : null;
  const inOrganization = new Set(orgMemberIds ?? []);
  const onBoard = [board.ownerId, ...(board.collaborators ?? [])];
  const ids = [
    // A board open to its organization is in one, so its members have loaded.
    ...new Set([...onBoard, ...(isOpenToOrganization(board) ? orgMemberIds! : [])]),
  ];
  const snaps = await db.getAll(...ids.map((id) => db.collection("users").doc(id)));
  return ids.map((id, index) => {
    const snap = snaps[index];
    const user = snap?.exists ? (snap.data() as Partial<User>) : {};
    const role: BoardRole =
      id === board.ownerId ? "owner" : onBoard.includes(id) ? "collaborator" : "organization";
    return {
      id,
      name: user.displayName || user.email || "Unknown user",
      email: user.email ?? "",
      role,
      ...(orgMemberIds && !inOrganization.has(id) ? { external: true as const } : {}),
    };
  });
}

/** Lists, labels and members of a board already loaded (and access-checked). */
export async function loadBoardParts(
  db: Firestore,
  board: Board,
): Promise<BoardContext> {
  const [lists, labels, members] = await Promise.all([
    loadOrdered<List>(db, board.id, "lists"),
    loadOrdered<Label>(db, board.id, "labels"),
    loadMembers(db, board),
  ]);
  return { board, lists, labels, members };
}

export async function loadBoardContext(
  db: Firestore,
  uid: string,
  boardId: string,
): Promise<BoardContext> {
  return loadBoardParts(db, await requireBoard(db, uid, boardId));
}

export function loadLists(db: Firestore, boardId: string): Promise<List[]> {
  return loadOrdered<List>(db, boardId, "lists");
}

/** All tasks in one list, archived or not (order keys span both). */
export async function loadListTasks(
  db: Firestore,
  boardId: string,
  listId: string,
): Promise<Task[]> {
  const snap = await boardDoc(db, boardId)
    .collection("tasks")
    .where("listId", "==", listId)
    .get();
  return snap.docs.map((doc) => withId<Task>(doc));
}

/** The list new tasks go to by default: the first non-archival one. */
export function defaultList(ctx: BoardContext): List {
  const list = ctx.lists.find((l) => !isArchivalList(ctx.board, l.id));
  if (!list) {
    throw new ToolError(
      "This board has no lists to add tasks to yet. Create one with create_list.",
    );
  }
  return list;
}

/** Active tasks a list already holds, ignoring `exceptTaskId`. */
export function activeCount(tasks: Task[], exceptTaskId?: string): number {
  return tasks.filter((task) => !task.archive && task.id !== exceptTaskId).length;
}

/** A task to create, already checked against the board. */
export type NewTask = {
  title: string;
  /** HTML, as the task editor stores it. */
  description: string;
  assignedTo: string[];
  labelIds: string[];
  startDate: Date | null;
  dueDate: Date | null;
  color: string | null;
};

/**
 * Adds tasks to the bottom of a list, in the order given, as `uid`, once the
 * caller has checked `uid` can edit the board. A list that isn't archival must
 * have room for all of them. Tasks created straight into an archival list are
 * archived. Resolves with the tasks as written, without their timestamps.
 */
export async function createTasksInList(
  db: Firestore,
  { board, list, uid, tasks }: { board: Board; list: List; uid: string; tasks: NewTask[] },
): Promise<Task[]> {
  const archival = isArchivalList(board, list.id);
  const listTasks = await loadListTasks(db, board.id, list.id);
  const room = MAX_TASKS_PER_LIST - activeCount(listTasks);
  if (!archival && tasks.length > room) {
    throw new ToolError(room > 0 ? LIST_ROOM_MESSAGE(list.title, room) : LIST_FULL_MESSAGE(list.title));
  }

  const placed: { order?: string }[] = [...listTasks];
  const batch = db.batch();
  const created = tasks.map((task) => {
    const ref = boardDoc(db, board.id).collection("tasks").doc();
    const order = getOrderAtEnd(placed);
    placed.push({ order });
    const fields = {
      listId: list.id,
      title: task.title,
      description: task.description,
      order,
      startDate: task.startDate ? Timestamp.fromDate(task.startDate) : null,
      dueDate: task.dueDate ? Timestamp.fromDate(task.dueDate) : null,
      calendarEventId: null,
      calendarSyncEnabled: false,
      // Every task carries `archive` so the board's `archive == false`
      // query finds it; one created straight into an archive is archived.
      archive: archival,
      createdBy: uid,
      assignedTo: [...new Set(task.assignedTo)],
      labelIds: [...new Set(task.labelIds)],
      color: task.color,
      attachments: [],
      commentCount: 0,
    };
    batch.set(ref, {
      ...fields,
      archivedAt: archival ? FieldValue.serverTimestamp() : null,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { id: ref.id, ...fields } as unknown as Task;
  });
  await batch.commit();
  return created;
}

export function loadSprints(db: Firestore, boardId: string): Promise<Sprint[]> {
  return loadOrdered<Sprint>(db, boardId, "sprints");
}

/** Active (non-archived) tasks — the same set the board view streams. */
export async function loadActiveTasks(
  db: Firestore,
  boardId: string,
): Promise<Task[]> {
  const snap = await boardDoc(db, boardId)
    .collection("tasks")
    .where("archive", "==", false)
    .get();
  return snap.docs.map((doc) => withId<Task>(doc));
}

export async function loadArchivedTasks(
  db: Firestore,
  boardId: string,
): Promise<Task[]> {
  const snap = await boardDoc(db, boardId)
    .collection("tasks")
    .where("archive", "==", true)
    .get();
  return snap.docs.map((doc) => withId<Task>(doc));
}

export async function requireTask(
  db: Firestore,
  boardId: string,
  taskId: string,
): Promise<Task> {
  const snap = await taskDoc(db, boardId, taskId).get();
  if (!snap.exists) {
    throw new ToolError(
      `Task ${taskId} was not found on board ${boardId}. Use search_tasks or get_board to find task ids.`,
    );
  }
  return withId<Task>(snap);
}

export function isArchivalList(board: Board, listId: string): boolean {
  return (board.archivalListIds ?? []).includes(listId);
}

const normalize = (value: string) => value.trim().toLowerCase();

function describeOptions(names: string[]): string {
  return names.length > 0 ? names.join(", ") : "(none)";
}

/** Find a list by id or (case-insensitive) title. */
export function findList(lists: List[], ref: string): List | undefined {
  return (
    lists.find((list) => list.id === ref) ??
    lists.find((list) => normalize(list.title) === normalize(ref))
  );
}

export function resolveList(lists: List[], ref: string): List {
  const list = findList(lists, ref);
  if (!list) {
    throw new ToolError(
      `No list matches "${ref}". Lists on this board: ${describeOptions(lists.map((l) => l.title))}.`,
    );
  }
  return list;
}

/** Find a label by id or name, case-insensitive, with or without its emoji. */
export function findLabel(labels: Label[], ref: string): Label | undefined {
  const wanted = normalize(ref);
  return (
    labels.find((label) => label.id === ref) ??
    labels.find(
      (label) =>
        normalize(label.name) === wanted ||
        normalize(`${label.emoji ?? ""} ${label.name}`) === wanted,
    )
  );
}

export function resolveLabels(labels: Label[], refs: string[]): Label[] {
  return refs.map((ref) => {
    const label = findLabel(labels, ref);
    if (!label) {
      throw new ToolError(
        `No label matches "${ref}". Labels on this board: ${describeOptions(labels.map((l) => l.name))}. Use create_label to add one.`,
      );
    }
    return label;
  });
}

/**
 * Find a board member by "me", id, email, full name or first name
 * (case-insensitive). Returns undefined when nobody matches; throws when a
 * name is ambiguous.
 */
export function findMember(
  members: Member[],
  ref: string,
  uid: string,
): Member | undefined {
  const wanted = normalize(ref);
  if (wanted === "me") return members.find((member) => member.id === uid);
  const direct =
    members.find((member) => member.id === ref) ??
    members.find((member) => member.email && normalize(member.email) === wanted);
  if (direct) return direct;

  const unique = (matches: Member[]) => {
    if (matches.length > 1) {
      throw new ToolError(
        `More than one member matches "${ref}" (${matches.map((m) => m.name).join(", ")}); use their email instead.`,
      );
    }
    return matches[0];
  };
  return (
    unique(members.filter((member) => normalize(member.name) === wanted)) ??
    unique(members.filter((member) => normalize(member.name).split(/\s+/)[0] === wanted))
  );
}

export function resolveMembers(
  members: Member[],
  refs: string[],
  uid: string,
): Member[] {
  return refs.map((ref) => {
    const member = findMember(members, ref, uid);
    if (!member) {
      throw new ToolError(
        `No member of this board matches "${ref}". Members: ${describeOptions(
          members.map((m) => (m.email ? `${m.name} <${m.email}>` : m.name)),
        )}. Only board members can be assigned: share the board with someone, from the app, to assign them.`,
      );
    }
    return member;
  });
}
