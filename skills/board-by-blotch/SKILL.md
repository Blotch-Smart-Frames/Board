---
name: board-by-blotch
description: >-
  Plan and track work in Board by Blotch, a kanban app, and book its meeting
  rooms, through Board's MCP server. Use when the user mentions Board or
  board-by-blotch.web.app, asks what's on their plate or what a teammate is
  working on, wants tasks created, assigned, labelled, moved, archived or
  commented on (from notes, a conversation, an issue or a PR), wants a standup,
  status or overdue summary, or wants to find, book or cancel a meeting room,
  set a meeting's agenda or turn its action items into tasks. Also covers
  connecting Board to Claude Code, Claude, ChatGPT, Cursor or VS Code, and
  building a meeting room door display on Board's room display API.
metadata:
  author: Blotch Smart Frames
  version: "0.1"
---

# Board by Blotch

[Board](https://board-by-blotch.web.app) is a kanban app. Boards have lists (columns such as "To Do", "In Progress" and "Done"), and lists hold tasks. Board also runs offices with meeting rooms, which people book from the app, Google Calendar, an AI assistant or a QR code by the door, where a Blotch smart frame shows whether the room is free.

You work with Board through its MCP server, as the signed-in user. What you do shows in Board under their name, and a task's history records edits, assignments, labels and moves to another list, though not reordering within a list.

## Connect first

If no Board tools (`list_boards`, `get_board`, ...) are available, the server isn't connected. In Claude Code:

```sh
claude mcp add --transport http board https://board-by-blotch.web.app/mcp
```

Then authenticate with `/mcp`: a browser opens where the user signs in to Board and approves access. For Claude, ChatGPT, Cursor, VS Code and other clients, read [connecting.md](references/connecting.md).

## Rules

1. **Confirm before anything that can't be undone.** Ask before `delete_task`, `delete_comment` or `cancel_booking`. To get a task out of the way, move it to an archival list instead of deleting it: that archives it, and moving it out restores it.
2. **A list holds at most 20 active tasks.** Archival lists have no limit. When a create or move fails because a list is full, say so and suggest archiving finished tasks. Don't spread tasks over other lists to make them fit.
3. **Look before you write.** Call `get_board` (with `includeTasks: false` when you only need its shape) to learn a board's lists, labels and members. Only board members can be assigned: the people it's shared with and, for a board open to its organization, everyone in that. Members marked `external` are from outside the organization; say so when you assign them. Labels belong to one board; ask before inventing new ones with `create_label`.
4. **Task tools need both `boardId` and `taskId`.** Ids come from earlier results. Lists, labels, people and rooms can also be given by name, and `"me"` is the signed-in user.
5. **Dates and times.** Task dates take `YYYY-MM-DD` or an ISO 8601 date-time with an offset. Room times without an offset are in the office's time zone (`list_offices` gives each office's `timeZone`); name the time zone when it isn't the user's.
6. **Agendas are visible to the whole office.** Check with the user before putting tasks from a private board on a meeting's agenda. Leave `showOnDisplay` off unless they want the agenda on the door display.
7. **Sharing happens in the app.** The server can't share boards or change who is in an office, so no prompt can give someone access. Send the user to Board for that.
8. **Write as the user would.** Titles and comments appear under the user's name. Keep titles short and specific, and put detail and links in the description. A task's title has at most 70 characters and a list's 30, as in the app.

## Boards and tasks

| To                                                  | Use                                                                                                 |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| See what's assigned to the user                     | `list_my_tasks`: sorted by due date, overdue flagged                                                |
| See a board as the team does                        | `get_board`                                                                                         |
| Find tasks by person, list, label, text or due date | `search_tasks`: filters combine; `assignee: "unassigned"`, `overdue: true`, `includeArchived: true` |
| Read a task with its comments and history           | `get_task` with `includeHistory: true`                                                              |
| Create a task                                       | `create_task`: at the bottom of the list, or of the board's first list that isn't archival          |
| Change a title, description, dates or card color    | `update_task`: `null` clears a date or the color                                                    |
| Assign people or label it                           | `assign_task`, `label_task` with `add` and `remove`                                                 |
| Move it along the board, reorder or archive it      | `move_task`; `index` reorders within a list                                                         |
| Move it to another board                            | `move_task_to_board`: it gets a new id there, and its labels are dropped                            |
| Comment                                             | `add_comment`, `update_comment` (your own), `delete_comment`                                        |
| Add or change lists and labels                      | `create_list`, `update_list`, `create_label`                                                        |

Common jobs:

- **What's on my plate.** `list_my_tasks`. Lead with what's overdue or due this week, then the rest by board.
- **Standup or status for someone.** `search_tasks` with `assignee` and `list` (such as "In Progress"), then `get_task` with `includeHistory` for what changed lately.
- **Turn notes, an issue or a PR into tasks.** `get_board` for the lists, labels and members, then propose each task's title, list, assignees, labels and due date. When there are more than a few, create them once the user agrees. Link back to the source in the description.
- **Finish something.** `move_task` to the done or archival list, with a comment saying how it ended (a merged PR's link, say) when there's something to say.
- **Triage overdue work.** `search_tasks` with `overdue: true`, then suggest a new date, owner or archiving for each. Change nothing without asking.

A due date changed here doesn't move the task's Google Calendar event, if it has one, until the task is next edited in the app.

## Meeting rooms

Rooms belong to offices, and each office to an organization. Everyone in the organization sees its offices; their role there says whether they can book rooms, set them up or change other people's bookings, which `list_offices` gives as `canBook` and `canManageRooms`. Offices and boards are separate.

- **Find and book.** `find_free_room` with `start` and `end`, and `capacity`, `amenities` (`display`, `projector`, `video-call`, `speakerphone`, `screen-sharing`, `whiteboard`, `phone`, `air-conditioning`, `step-free-access`) and `customFacilities` (the office's own, named as `list_rooms` gives them) if needed; it lists the smallest suitable rooms first. Then `book_room`. Unless the user named the room, confirm the room and time before booking.
- **A room's day.** `get_room_schedule`, with `date` as `YYYY-MM-DD` (today when left out). `list_rooms` says whether each room is free right now.
- **Who's coming, and what about.** `book_room` also takes `attendees`, as email addresses, and a `description` in Markdown for notes or a written agenda. People from outside the organization are marked `external`, and asking them takes a role that may add people from outside. Board lists the people with the meeting but sends nobody an invitation: say so if the user expects one to go out.
- **Move a meeting.** There's no tool for it. Book the new time first, then cancel the old booking, with the user's go-ahead. If the new time overlaps the old one in the same room, `book_room` refuses it while the old booking stands: say so, and cancel first only if the user accepts that someone else could take the room in between. `cancel_booking` works only before the meeting starts, and only for the person who booked it or someone whose role manages everyone's bookings. Meetings that came from Google Calendar are changed in Google Calendar.
- **Meetings and tasks.** A meeting can have an agenda of up to 10 tasks from one board: `book_room` with `boardId` and `taskIds`, or `set_meeting_agenda` later. Afterwards, `add_meeting_action_items` turns what was agreed into new tasks (up to 30 for each meeting, on the agenda's board unless you give another), and `assign_task` gives each an owner.

Check-in, releasing rooms nobody turned up for, privacy and Google Calendar: [meeting-rooms.md](references/meeting-rooms.md).

## Door displays

A room's door display shows whether it's free now, the meeting on now, the rest of the day, and a QR code for booking or checking in. On a Blotch smart frame it's the Board Room widget, which reads the room with a display key that someone whose role manages rooms makes in the room's **Door display** dialog. To build another kind of display on the same API, read [door-displays.md](references/door-displays.md).

## References

- [connecting.md](references/connecting.md): adding the server to each client, and what it can and can't do.
- [tools.md](references/tools.md): every tool and its arguments.
- [meeting-rooms.md](references/meeting-rooms.md): offices, rooms, bookings, check-in, privacy, Google Calendar and limits.
- [door-displays.md](references/door-displays.md): display keys, the Blotch frame, and the room display API.
