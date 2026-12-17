import type { Firestore } from "firebase-admin/firestore";
import type { Board } from "@blotch/model";

/**
 * How someone comes to be on a board: they own it, it's shared with them, or
 * it's open to the whole of its organization, which they're in.
 */
export type BoardRole = "owner" | "collaborator" | "organization";

export const isOpenToOrganization = (board: Board): boolean =>
  board.visibility === "organization" && !!board.orgId;

/**
 * How `uid` comes to be on the board, as firestore.rules' canOpenBoard
 * decides; null when they can't open it.
 */
export async function boardRole(
  db: Firestore,
  board: Board,
  uid: string,
): Promise<BoardRole | null> {
  if (board.ownerId === uid) return "owner";
  if ((board.collaborators ?? []).includes(uid)) return "collaborator";
  if (!isOpenToOrganization(board)) return null;
  const member = await db
    .collection("organizations")
    .doc(board.orgId!)
    .collection("members")
    .doc(uid)
    .get();
  return member.exists ? "organization" : null;
}
