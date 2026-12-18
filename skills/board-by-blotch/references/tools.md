# Board's MCP tools

Every tool Board's MCP server offers, with its arguments. An argument marked _optional_ can be left out.

Ids come from earlier results. Lists, labels, people and rooms can also be given by name, and `"me"` means the signed-in user. Task dates are `YYYY-MM-DD` or an ISO 8601 date-time with an offset. Room times are ISO 8601 date-times such as `2026-10-20T14:00`; without an offset, they're in the office's time zone.

## You

### `get_current_user`

The signed-in user's id, name and email. Tasks are assigned to people by these ids.

## Reading boards and tasks

### `list_boards`

Every board the user can open: ones they own, ones shared with them, and ones open to everyone in their organization. Each says how the user is on it (`role`: `owner`, `collaborator` or `organization`), its organization, or `external` when it was shared from an organization the user isn't in, and the sidebar folder it sits in. Start here to find board ids.

### `get_board`

A board as the team sees it: its lists in order with their active tasks, plus its members, labels and sprints. Archived tasks are left out. Members are everyone who can be assigned: the people the board is shared with, and everyone in its organization when it's open to them. People from outside the organization are marked `external`.

- `boardId`
- `includeTasks` _optional_: `false` for the lists, members and labels without tasks. Default `true`.

### `list_my_tasks`

The user's active tasks across all their boards, or one. Sorted by due date with undated tasks last, and overdue ones flagged.

- `boardId` _optional_: only this board.

### `search_tasks`

Tasks across all boards, or one, matching every filter given. Archived tasks are left out unless asked for.

- `boardId` _optional_: only this board.
- `text` _optional_: text in the title or description, ignoring case.
- `assignee` _optional_: a member's name, email or id; `"me"`; or `"unassigned"`.
- `list` _optional_: a list's name or id, such as `"In Progress"`.
- `label` _optional_: a label's name or id.
- `dueBefore`, `dueAfter` _optional_: dates.
- `overdue` _optional_: `true` for overdue tasks only.
- `includeArchived` _optional_: `true` to search archived tasks too.
- `limit` _optional_: up to 200 results. Default 50.

### `get_task`

One task in full: its description, assignees, labels, dates, attachments and comments.

- `boardId`, `taskId`
- `includeHistory` _optional_: `true` for up to 50 recent activity entries.

## Changing tasks

### `create_task`

A new task at the bottom of a list. A list that isn't archival holds at most 20 active tasks.

- `boardId`
- `title`: up to 70 characters, as in the app. Put the detail in the description.
- `list` _optional_: the list's name or id. Default: the board's first list that isn't archival.
- `description` _optional_: plain text or light Markdown.
- `assignees` _optional_: board members by name, email or id.
- `labels` _optional_: the board's labels by name or id.
- `startDate`, `dueDate` _optional_: dates. The due date is the deadline.
- `color` _optional_: the card's color, as a hex color like `#3B82F6`.

### `update_task`

Changes a task's title, description, dates or card color. `null` clears a date or the color.

- `boardId`, `taskId`
- `title`, `description` _optional_: a title of up to 70 characters. The description replaces the old one.
- `startDate`, `dueDate`, `color` _optional_

### `assign_task`

Adds or removes assignees. Only the board's members can be assigned.

- `boardId`, `taskId`
- `add`, `remove` _optional_: people by name, email, id or `"me"`.

### `label_task`

Adds or removes labels. Labels belong to the board.

- `boardId`, `taskId`
- `add`, `remove` _optional_: labels by name or id.

### `move_task`

Moves a task to another list on its board, or reorders it in its list. Moving it into an archival list archives it; moving it out restores it.

- `boardId`, `taskId`
- `list`: the destination list's name or id. Give its current list to reorder it.
- `index` _optional_: its position in the list, `0` at the top. Default: the bottom.

### `move_task_to_board`

Moves a task, with its comments and history, to a list on another board. It gets a new id there, and loses its labels, which belong to the old board. The user must be a member of both boards.

- `boardId`: the board it's on now.
- `taskId`
- `targetBoardId`
- `targetList` _optional_: a list on the target board. Default: its first list that isn't archival.

### `delete_task`

Deletes a task for good, with its comments, history and attachments. To keep a record, move it to an archival list instead. Confirm with the user first.

- `boardId`, `taskId`

## Comments

### `add_comment`

Comments on a task as the user.

- `boardId`, `taskId`
- `text`: up to 10,000 characters.

### `update_comment`

Replaces a comment's text. Only the user's own comments.

- `boardId`, `taskId`, `commentId`, `text`

### `delete_comment`

Deletes a comment: the user's own, or any comment on a board they own. Confirm with the user first.

- `boardId`, `taskId`, `commentId`

## Lists and labels

### `create_list`

Adds a list to a board.

- `boardId`
- `title`: up to 30 characters, as in the app.
- `index` _optional_: its position among the lists, from `0`. Default: the end.

### `update_list`

Renames a list, moves it, or both.

- `boardId`
- `list`: its current name or id.
- `title`, `index` _optional_: a title of up to 30 characters.

### `create_label`

Adds a label to a board, so tasks can be labelled with it.

- `boardId`
- `name`: up to 50 characters, such as `"Bug"`.
- `color` _optional_: a hex color. Default: one the board doesn't use yet.
- `emoji` _optional_: shown before the name.

## Meeting rooms

### `list_offices`

The offices of every organization the user is in, with each one's time zone, the `organization` that runs it, and whether the user's role there lets them book rooms (`canBook`) and set rooms up (`canManageRooms`).

### `list_rooms`

An office's rooms, or every office's, with their seats, facilities, and whether each is free right now. `amenities` lists the built-in facilities; `customFacilities` names any the office added itself, such as "Zoom Room".

- `officeId` _optional_

### `find_free_room`

Rooms free for the whole of a time slot, smallest suitable rooms first.

- `start`, `end`
- `capacity` _optional_: seats needed.
- `amenities` _optional_: built-in facilities the room must have: `display`, `projector`, `video-call`, `speakerphone`, `screen-sharing`, `whiteboard`, `phone`, `air-conditioning`, `step-free-access`.
- `customFacilities` _optional_: facilities the office added itself that the room must have, by the names `list_rooms` gives. Case doesn't matter.
- `officeId` _optional_: default every office.

### `get_room_schedule`

A room's bookings for a day, in the office's time zone.

- `room`: its name or id.
- `date` _optional_: `YYYY-MM-DD`. Default: today.
- `officeId` _optional_: needed only when the user is in more than one office.

### `book_room`

Books a room for the user. It fails if any of the time is taken. A booking lasts up to 12 hours and starts up to a year ahead.

- `room`, `start`, `end`
- `title` _optional_: what the meeting is, up to 120 characters. Everyone in the office's organization sees it.
- `description` _optional_: what the meeting is about, in Markdown, up to 5,000 characters: notes, links, a written agenda. Everyone in the office's organization sees it.
- `attendees` _optional_: email addresses of up to 50 people coming. People in the office's organization are listed by name, anyone else as a guest from outside it, which takes a role that may add people from outside. Nobody is sent an invitation.
- `boardId`, `taskIds` _optional_: an agenda of up to 10 tasks from one board, in the order to discuss them. Action items go to this board by default.
- `showAgendaOnDisplay` _optional_: show the agenda's task titles on the room's door displays, if the room shows meeting titles. Default `false`.
- `officeId` _optional_

### `cancel_booking`

Cancels a booking that hasn't started. Only the person who booked it, or someone whose role manages everyone's bookings, can. Meetings from Google Calendar are cancelled there. Confirm with the user first.

- `bookingId`: from `get_room_schedule` or `book_room`.
- `officeId` _optional_

### `set_meeting_agenda`

Sets the tasks a meeting is about, replacing its agenda, or clears it when `boardId` is left out. Only the person who booked it, or someone whose role manages everyone's bookings, can, until the meeting ends. Everyone in the office's organization can see the agenda's task titles.

- `bookingId`
- `boardId`, `taskIds` _optional_: up to 10 tasks from one board.
- `showOnDisplay` _optional_: as `showAgendaOnDisplay` above.
- `officeId` _optional_

### `add_meeting_action_items`

Adds a meeting's action items to a board as new tasks, at the bottom of a list, and lists them on the booking. Works before, during and after the meeting.

- `bookingId`
- `items`: one task title for each action item, each up to 70 characters. A meeting has at most 30 action items in all, counting ones added before.
- `boardId` _optional_: default the board of the meeting's agenda.
- `list` _optional_: default the board's first list that isn't archival.
- `officeId` _optional_
