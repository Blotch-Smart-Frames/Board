import { McpServer } from "@modelcontextprotocol/server";
import { registerBoardTools } from "./tools/board-tools";
import { registerReadTools } from "./tools/read-tools";
import { registerRoomTools } from "./tools/room-tools";
import { registerTaskTools } from "./tools/task-tools";
import type { ToolContext } from "./tools/shared";

const INSTRUCTIONS = `Board is a kanban app. Boards have lists (columns, e.g. "To Do", "In Progress", "Done"), and lists hold tasks (tickets).

- Start with list_boards, list_my_tasks or get_board. Use ids from earlier results; lists, labels and people can also be given by name.
- Tasks live on a board, so task tools need both boardId and taskId.
- A non-archival list holds at most 20 active tasks. Moving a task into a list marked "archival" archives it; moving it out restores it.
- Only board members can be assigned: the people a board is shared with, and everyone in its organization when it's open to them. Members marked external are from outside the organization. Dates are ISO 8601; a plain YYYY-MM-DD date is fine.
- Every change is made as the signed-in user and shows in the task's history.
- Confirm with the user before deleting tasks or comments.

Board also books meeting rooms. Rooms belong to offices, which have their own members.
- list_rooms shows the rooms and whether each is free now; find_free_room finds rooms free for a slot, with enough seats and the equipment needed.
- Times without an offset are the office's local time (see its timeZone).
- book_room books as the signed-in user and fails if any of the time is taken. Confirm with the user before cancelling a booking.
- A meeting can have an agenda of tasks from one board (book_room or set_meeting_agenda), and its action items become new tasks with add_meeting_action_items. Everyone in the office's organization can see their titles, so check with the user before putting tasks from a private board on an agenda.`;

/**
 * A fresh MCP server exposing Board to one signed-in user. Built per request
 * (the HTTP handler is stateless), so every tool closes over that user's uid.
 */
export function createBoardMcpServer(ctx: ToolContext): McpServer {
  const server = new McpServer(
    { name: "board", title: "Board", version: "1.0.0", websiteUrl: ctx.appUrl },
    { instructions: INSTRUCTIONS },
  );
  registerReadTools(server, ctx);
  registerTaskTools(server, ctx);
  registerBoardTools(server, ctx);
  registerRoomTools(server, ctx);
  return server;
}
