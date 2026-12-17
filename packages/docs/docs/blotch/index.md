---
sidebar_position: 1
sidebar_label: Overview
slug: /blotch
---

# Board on Blotch smart frames

A [Blotch Smart Frame](https://blotch.ink) is a wall-mounted e-ink display. Hung by a meeting room's door, it can show the room's day from Board: whether the room is free, the meeting on now, what's next, and a QR code that people scan to book the room or check in.

The frame shows Board through the **Board Room** widget, from Blotch's Widget Library. The widget reads one room from Board's [room display API](../api/index.md) with a display key, and Board tells the frame to refresh whenever something about the room changes.

```mermaid
flowchart LR
  people["Bookings from Board,<br/>Google Calendar, AI assistants<br/>and the door"] --> board[(Board)]
  board -- "room display API" --> frame["Blotch frame by the door<br/>(Board Room widget)"]
  board -- "something changed" --> push["Blotch's push server"]
  push -- "refresh" --> frame
  frame -. "QR code" .-> page["The room's page in Board"]
```

## What you need

- **A Board office with the room in it**, and a role in its organization that manages rooms, such as admin or room manager, to make the room's display key. See [Offices and roles](../guide/meeting-rooms/offices.md).
- **A Blotch Smart Frame**, set up in the [Blotch Console](https://console.blotch.app). See Blotch's guide to [setting up a frame](https://docs.blotch.app/frame/set-up).
- **Power by the door**, if the frame should change the moment a booking does. On battery, it shows the room as of its last scheduled update.

## Set it up

1. [Make a display key](./door-display.md#1-make-a-display-key-in-board) for the room in Board.
2. [Add the Board Room widget](./door-display.md#2-add-the-board-room-widget) to a page of the frame, and paste in the key.
3. [Keep the frame up to date](./door-display.md#3-keep-it-up-to-date): plug it in and put it in Power Intensive Mode.

[Show a room on a Blotch frame](./door-display.md) walks through each step.

## Learn more

- [How live updates work](./live-updates.md): how Board gets a change onto the frame within seconds.
- [Troubleshooting](./troubleshooting.md): what each notice on the frame means.
- [Room settings](../guide/meeting-rooms/rooms.md): privacy, check-in, and booking at the door, which decide what the frame shows.
