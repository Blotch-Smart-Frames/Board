/**
 * Boards written straight to the emulator, in the shapes the app writes them, for a test whose
 * subject is what happens on a board rather than how the board was made.
 */
import { randomUUID } from "node:crypto";

import { type Board, type BoardVisibility, type Label, type List, type Task } from "@blotch/model";
import { type APIRequestContext } from "@playwright/test";
import { generateNKeysBetween } from "fractional-indexing";

import { seedDocuments } from "./firestore";
import { type SeedData } from "./firestore-value";

/**
 * A task to seed: a title, and any field the test cares about. Everything else takes the value a
 * task the app adds starts with.
 */
export type TaskSeed = { readonly title: string } & Partial<
  Omit<SeedData<Task>, "id" | "listId" | "order" | "title">
>;

export type ListSeed = {
  readonly title: string;
  readonly tasks?: readonly TaskSeed[];
};

export type LabelSeed = Pick<Label, "name" | "color"> & { readonly emoji?: string };

/**
 * What {@link seedBoard} wrote, with each list's and task's id, in the order they were given.
 */
export type SeededBoard = {
  readonly boardId: string;
  readonly title: string;
  readonly lists: readonly {
    readonly id: string;
    readonly title: string;
    readonly tasks: readonly { readonly id: string; readonly title: string }[];
  }[];
  readonly labels: readonly { readonly id: string; readonly name: string }[];
};

/**
 * The lists a board the app makes starts with none of: the ones most tests want.
 */
export const DEFAULT_LISTS: readonly ListSeed[] = [
  { title: "To Do" },
  { title: "In Progress" },
  { title: "Done" },
];

const newId = (): string => randomUUID().replaceAll("-", "").slice(0, 20);

/**
 * The fields a task the app adds starts with, nulls included, as the app writes them.
 */
const newTaskFields = (createdBy: string, now: Date): Record<string, unknown> => ({
  description: "",
  startDate: null,
  dueDate: null,
  calendarEventId: null,
  calendarSyncEnabled: false,
  archive: false,
  archivedAt: null,
  createdBy,
  assignedTo: [],
  labelIds: [],
  color: null,
  attachments: [],
  commentCount: 0,
  createdAt: now,
  updatedAt: now,
});

/**
 * Writes a board owned by `ownerId`, with its lists, their tasks and its labels, in one commit.
 *
 * @param collaborators - The UIDs it is shared with, as sharing leaves them. Someone not in its
 *   organization is from outside it, and the app marks them so.
 * @param labels - Its labels. The app gives a new board a default set; a seeded one has only these.
 * @param orgId - The organization it belongs to: by default its owner's own, which every test
 *   account has, with the account's UID for an id.
 * @param visibility - Who can open it: only its people, as a new board starts, or everyone in its
 *   organization.
 */
export async function seedBoard(
  request: APIRequestContext,
  ownerId: string,
  {
    title = `E2E Board ${newId().slice(0, 6)}`,
    lists = DEFAULT_LISTS,
    labels = [],
    collaborators = [],
    archivalListTitles = [],
    orgId = ownerId,
    visibility = "private",
  }: {
    readonly title?: string;
    readonly lists?: readonly ListSeed[];
    readonly labels?: readonly LabelSeed[];
    readonly collaborators?: readonly string[];
    /** Lists, by title, that archive a task dragged into them. */
    readonly archivalListTitles?: readonly string[];
    readonly orgId?: string;
    readonly visibility?: BoardVisibility;
  } = {},
): Promise<SeededBoard> {
  const boardId = newId();
  const now = new Date();
  const documents: Record<string, Record<string, unknown>> = {};

  const listOrders = generateNKeysBetween(null, null, lists.length);
  const seededLists = lists.map((list, index) => {
    const listId = newId();
    const listData: SeedData<Omit<List, "id">> = {
      title: list.title,
      order: listOrders[index] as string,
      createdAt: now,
    };
    documents[`boards/${boardId}/lists/${listId}`] = listData;

    const taskOrders = generateNKeysBetween(null, null, list.tasks?.length ?? 0);
    const tasks = (list.tasks ?? []).map((task, taskIndex) => {
      const taskId = newId();
      documents[`boards/${boardId}/tasks/${taskId}`] = {
        ...newTaskFields(ownerId, now),
        ...task,
        listId,
        order: taskOrders[taskIndex] as string,
      };
      return { id: taskId, title: task.title };
    });
    return { id: listId, title: list.title, tasks };
  });

  const labelOrders = generateNKeysBetween(null, null, labels.length);
  const seededLabels = labels.map((label, index) => {
    const labelId = newId();
    const labelData: SeedData<Omit<Label, "id" | "emoji">> = {
      name: label.name,
      color: label.color,
      order: labelOrders[index] as string,
      createdAt: now,
      updatedAt: now,
    };
    // A label made without an emoji holds a null one, as the app writes it.
    documents[`boards/${boardId}/labels/${labelId}`] = { ...labelData, emoji: label.emoji ?? null };
    return { id: labelId, name: label.name };
  });

  const board: SeedData<Omit<Board, "id">> = {
    title,
    ownerId,
    orgId,
    visibility,
    collaborators: [...collaborators],
    archivalListIds: seededLists
      .filter((list) => archivalListTitles.includes(list.title))
      .map((list) => list.id),
    createdAt: now,
    updatedAt: now,
  };
  documents[`boards/${boardId}`] = board;

  await seedDocuments(request, documents);
  return { boardId, title, lists: seededLists, labels: seededLabels };
}
