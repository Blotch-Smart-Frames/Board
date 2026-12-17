---
sidebar_position: 6
---

# Troubleshooting

## The assistant has no Board tools

The server isn't connected, or the assistant hasn't signed in yet. In Claude Code, run `/mcp` and check that `board` is connected; if it says it needs authentication, choose it and sign in. In other assistants, open the connector's settings and connect it again. See [Connect an assistant](./connect.md).

## "Can't connect this app"

Board's connect page couldn't use the connection request.

- **"This connection request has expired or was already used."** A request lasts 10 minutes, and works once. Start connecting again from the assistant.
- **"This link is missing its connection request."** Go back to the assistant and start again, rather than opening the link by hand.

## "This app isn't registered with Board"

The assistant used a client id Board doesn't know, often one from a registration that's since been removed. Remove Board from the assistant, then add it again so it registers afresh.

## Connected to the wrong account

The assistant acts as whoever chose **Allow**. Disconnect it, sign in to Board with the account you want, and connect again. Check the account shown on the connect page before choosing **Allow**.

## "The list … is full"

A list holds at most 20 active tasks. Archive finished tasks by moving them to an archival list, or ask for the task to go in another list. See [Lists](../guide/boards/lists.md).

## The assistant can't assign someone

Only a board's members can be assigned to its tasks. Share the board with them in Board first. See [Share a board](../guide/boards/share-a-board.md).

## The assistant can't find a room or book it

- Rooms belong to offices, and an assistant sees only the offices of organizations you're in. Ask someone who can add members to add you to the organization.
- Booking takes a role that books rooms, and asking people from outside the organization takes one with **Add people from outside**. `list_offices` says whether you can book in each office.
- A booking fails if any of its time is taken. Ask for another time or room.
- Times without a time zone are read in the office's time zone. If you're elsewhere, say which time zone you mean.
- A meeting that came from Google Calendar is changed in Google Calendar, not through Board.

## A due date changed, but Google Calendar didn't

A task's Google Calendar event is updated by Board's app. After an assistant changes a due date, the event catches up the next time the task is edited in the app.

## The assistant asks too often, or not enough

Whether an assistant asks before each change is the assistant's setting, not Board's. Board marks deleting tasks and comments and cancelling bookings as destructive, and asks assistants to confirm those with you.
