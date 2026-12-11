---
sidebar_position: 1
sidebar_label: Overview
slug: /mcp
---

# Board's MCP server

Board has an [MCP](https://modelcontextprotocol.io) server, so AI assistants such as Claude, ChatGPT, Claude Code, Cursor and VS Code can work in Board for you: tell you what's on your plate, turn meeting notes into tasks, move work along, and book meeting rooms.

```text
https://board-by-blotch.web.app/mcp
```

It's a remote server over Streamable HTTP. Assistants sign in with OAuth: you approve each one in Board, and it can then do what you can do in Board, as you, and nothing more.

**[Connect an assistant →](./connect.md)**

## What you can ask

> What's on my plate this week?

> What has Sam got in progress on the Website board?

> Turn these meeting notes into tasks on the Launch board, and assign them to whoever's named.

> Move the "Pricing page" task to Done and comment with the PR link.

> Which tasks are overdue? Suggest new dates, but don't change anything yet.

> Find a room for six with a video call setup tomorrow at 2pm for an hour, and book it.

> Put the three tasks we're blocked on onto the agenda of Thursday's planning meeting.

> We agreed these follow-ups in the meeting: add them as tasks and assign them.

## What it can do

The assistant sees what you approved on Board's connect page:

- See your boards, lists, tasks, comments and team members.
- Create, edit, move, assign and delete tasks.
- Add comments, lists and labels.
- See your offices' meeting rooms, and book and cancel rooms for you.

Each of these is a [tool](./tools.md). Assistants pick the tools themselves, from what you ask.

## What it can't do

Some things happen only in Board's app, so no prompt can make an assistant do them:

- Share a board, or change who's on a board or in an office.
- Check in to a meeting, extend one, or end one early.
- Read anyone's Google Calendar.
- Delete a board, a list or a label.

Board's rules apply to an assistant just as they do to you in the app: a list holds at most 20 active tasks, only a board's members can be assigned to its tasks, and you can only book rooms in your own offices.

## Acting as you

Everything an assistant does is done as you, and shows in Board under your name, just as if you'd done it in the app. A task's history records its edits, assignments, labels and moves.

Good assistants ask before doing anything that can't be undone, and Board's server tells them to: it marks `delete_task`, `delete_comment` and `cancel_booking` as destructive, and its instructions ask assistants to confirm those with you first. Your assistant's own settings decide whether it asks before other changes too.

## For developers

- [Authorization](./authorization.md): the OAuth 2.1 flow, endpoints, and token lifetimes, for building a client.
- [Tools](./tools.md): every tool and its arguments.
- [Agent skill](./agent-skill.md): teach coding agents how Board works.
