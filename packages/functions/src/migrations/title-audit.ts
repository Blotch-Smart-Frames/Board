import type { Firestore } from "firebase-admin/firestore";
import { MAX_LIST_TITLE_LENGTH, MAX_TASK_TITLE_LENGTH } from "@blotch/model";

/** A task or list whose title is longer than its kind can now have. */
export type OverlongTitle = { path: string; length: number; title: string };

export type TitleAudit = {
  tasks: { scanned: number; overlong: OverlongTitle[] };
  lists: { scanned: number; overlong: OverlongTitle[] };
};

/**
 * Finds the tasks and lists, on every board, with titles longer than the app,
 * the MCP tools and the Firestore rules now let anyone write: ones from before
 * the limits held everywhere. It only reads. Such a title stays as it is until
 * someone changes it, and then the new one has to fit.
 */
export async function auditTitles(db: Firestore): Promise<TitleAudit> {
  const [tasks, lists] = await Promise.all([
    scan(db, "tasks", MAX_TASK_TITLE_LENGTH),
    scan(db, "lists", MAX_LIST_TITLE_LENGTH),
  ]);
  return { tasks, lists };
}

async function scan(db: Firestore, collection: "tasks" | "lists", max: number) {
  const snapshot = await db.collectionGroup(collection).get();
  const onBoards = snapshot.docs.filter((doc) => doc.ref.path.startsWith("boards/"));
  const overlong = onBoards.flatMap((doc) => {
    const title: unknown = doc.get("title");
    // Counted as the app and the rules count, in UTF-16 code units.
    return typeof title === "string" && title.length > max
      ? [{ path: doc.ref.path, length: title.length, title }]
      : [];
  });
  return { scanned: onBoards.length, overlong };
}
