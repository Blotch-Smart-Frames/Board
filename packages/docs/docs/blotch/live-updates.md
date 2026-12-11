---
sidebar_position: 3
---

# How live updates work

An e-ink frame doesn't keep a connection open: it wakes, draws its pages, and goes back to sleep. Board still gets a change onto the door within seconds, because the frame tells Board where to reach it, and Board calls that address whenever the room changes.

```mermaid
sequenceDiagram
  autonumber
  participant Frame as Blotch frame<br/>(Board Room widget)
  participant Board
  participant Push as Blotch's push server
  Frame->>Board: GET /api/v1/rooms/display<br/>Authorization: Bearer bdk_…<br/>X-Blotch-Hook-Url: https://live.blotch.app/hook/frame/…
  Board->>Board: Remember the hook URL for this room (for a day)
  Board-->>Frame: The room's display
  Note over Board: Later: a booking changes,<br/>or a meeting starts or ends
  Board->>Push: GET the hook URL
  Push->>Frame: Refresh this widget
  Frame->>Board: GET /api/v1/rooms/display (again)
  Board-->>Frame: The room's new display
```

## The hook URL

Each time the Board Room widget fetches the room, it sends its own push address in the `X-Blotch-Hook-Url` header: an address on Blotch's push server that wakes this widget on this frame. Board records it against the room, and calls it when the room changes.

Board accepts only addresses it's sure belong to a Blotch frame:

- `https` on `live.blotch.app`, with no port, user name, query or fragment.
- The path of a frame's widget: `/hook/frame/<frame>/widget/<widget>`.
- At most 512 characters.

Anything else is ignored: the display still gets the room, and refreshes on its own schedule. That way nobody can use the API to make Board call addresses of their choosing.

A room keeps up to 20 frames' addresses. Each address lasts a day from the frame's last fetch, so a frame that's taken down or moved to another room stops being called by the next day, with nothing to clean up.

## When Board calls the frame

| Something happens                                                                    | Board calls the frames showing the room |
| ------------------------------------------------------------------------------------ | --------------------------------------- |
| A booking is made, moved, cancelled, checked in to, extended or ended, from anywhere | Within about 10 seconds                 |
| A meeting starts or ends                                                             | Within a minute                         |
| Board gives the room back because nobody checked in                                  | Within a minute                         |
| The room's settings change, such as its name, privacy or check-in                    | Within about 10 seconds                 |
| An event changes on the room's linked Google calendar                                | Once Board has synced the calendar      |

Changes that land close together are gathered into a single call, so a burst of bookings wakes the frame once.

## Power Intensive Mode

The frame can take Board's calls only while it's awake to hear them, which is what **Power Intensive Mode** is for: plugged in, the frame listens for pushes all the time.

In **Standard Mode**, the frame sleeps between its scheduled updates and doesn't hear Board's calls. Each update draws the room as Board knows it then, so a meeting booked after one update appears at the next.

## Only Blotch frames are pushed to

Other displays poll the API instead. See [Build a door display](../api/build-a-display.md#4-keep-it-current).
