export type RoomsErrorCode =
  | "invalid-argument"
  | "not-found"
  | "permission-denied"
  | "failed-precondition";

/**
 * A booking request that can't go ahead, with a message fit to show the
 * person who made it. Callers translate it: callables into an HttpsError,
 * MCP tools into a tool error.
 */
export class RoomsError extends Error {
  constructor(
    readonly code: RoomsErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RoomsError";
  }
}
