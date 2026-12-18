import type { Firestore } from "firebase-admin/firestore";
import { MAX_LIST_TITLE_LENGTH, MAX_TASK_TITLE_LENGTH } from "@blotch/model";

/** A task or list whose title is longer than its kind can now have. */
export type OverlongTitle = { path: string; length: number; title: string };

export type TitleAudit = {
  tasks: { scanned: number; overlong: OverlongTitle[] };
  lists: { scanned: number; overlong: OverlongTitle[] };
};

/**
 * Finds the tasks and lists, on every board, with titles longer than the app
 * and the MCP tools let anyone write. A task's title is held there by the
 * Firestore rules too, so a long one is from before the limit. A list's title
 * isn't, so a long one may also be new, written straight through the Firestore
 * SDK. It only reads. Such a title stays as it is until someone changes it in
 * the app, and then the new one has to fit.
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

/**
 * The audit as lines to print: how many of each kind are too long, and with
 * `list`, each one found. A title is whatever someone wrote, so it's printed
 * escaped, in quotes: a line break or a terminal escape in it can't start a
 * line that reads as another entry, or change how the report shows.
 */
export function auditReport(audit: TitleAudit, list: boolean): string[] {
  const kinds = [
    ["Tasks", audit.tasks],
    ["Lists", audit.lists],
  ] as const;
  return kinds.flatMap(([kind, { scanned, overlong }]) => [
    `${kind}: ${overlong.length} of ${scanned} too long`,
    ...(list
      ? overlong.map(({ path, length, title }) => `  ${quoted(path)} (${length}): ${quoted(title)}`)
      : []),
  ]);
}

/**
 * Text as a JSON string, with more escaped than JSON escapes: DEL and the C1
 * controls, which some terminals act on, the line and paragraph separators,
 * which some viewers break a line at, and the bidirectional formatting
 * characters, which can reorder how the rest of the line shows.
 */
function quoted(text: string): string {
  return JSON.stringify(text).replace(
    /[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}
