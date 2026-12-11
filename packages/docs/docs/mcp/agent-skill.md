---
sidebar_position: 5
---

# Agent skill

The MCP server gives an assistant Board's tools. The **Board by Blotch** agent skill teaches it how to use them well: how to connect, how Board's boards and rooms work, and the habits Board expects, such as looking at a board before changing it and asking before deleting anything.

Install it from [skills.sh](https://skills.sh) into Claude Code and other agents that support skills:

```bash
npx skills add Blotch-Smart-Frames/Board
```

## What it teaches

- **Connecting** Board's MCP server to Claude Code, Claude, ChatGPT, Cursor or VS Code.
- **Reading work** across boards: what's assigned to you, what a teammate has in progress, what's overdue.
- **Changing work** the way your team would: creating tasks from notes, issues or pull requests; assigning, labeling, moving and archiving them; and commenting. All within Board's rules: 20 active tasks a list, archival lists, and labels and members that belong to a board.
- **Booking meeting rooms:** finding a free room with enough seats and the right facilities, booking it, and moving or cancelling a booking once you agree.
- **Linking meetings to tasks:** giving a meeting an agenda of tasks, and turning its action items into new tasks afterwards.
- **Building a door display** on the [room display API](../api/index.md), or setting up a [Blotch frame](../blotch/index.md) as one.

## The rules it follows

1. Confirm before anything that can't be undone, such as deleting a task or cancelling a booking. To get a task out of the way, move it to an archival list instead.
2. Respect the 20-task limit of a list. When a list is full, say so and suggest archiving finished tasks, rather than spreading tasks over other lists.
3. Look at a board before writing to it, to learn its lists, labels and members. Ask before inventing new labels.
4. Treat agendas as visible to the whole office, and check before putting tasks from a private board on one.
5. Send people to Board's app to share boards or change who's in an office, which the server can't do.
6. Write titles and comments as you would, since they appear under your name.

## Source

The skill lives in [`skills/board-by-blotch`](https://github.com/Blotch-Smart-Frames/Board/tree/master/skills/board-by-blotch) in Board's repository. Its tools reference is checked against the server's tools by Board's tests, so it stays in step with the server.
