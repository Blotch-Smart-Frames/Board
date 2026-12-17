---
sidebar_position: 2
---

# Show a room on a Blotch frame

Set up a Blotch frame by a meeting room's door to show the room's day from Board. It takes about five minutes.

You need a role in the room's organization in Board that manages rooms, such as admin or room manager, and to have the frame set up in the [Blotch Console](https://console.blotch.app).

## 1. Make a display key in Board

1. In Board, open **Rooms**, then the office the room is in.
2. On the room's card, choose the QR code button. **Door display** opens.
3. Under **Display keys**, name the key after the frame in **New key for**, such as "Frame by the door". Then choose **Create key**.
4. Choose **Copy**. Board shows the key only once, so paste it in the next step straight away.

The key reads this room's schedule and nothing else. It works until you hold **Revoke** beside it. Make a key for each frame, so you can revoke one without the others. See [Display keys](../api/display-keys.md).

## 2. Add the Board Room widget

In the Blotch Console, [install](https://docs.blotch.app/frame/install-widgets) the **Board Room** widget on a page of the frame, and paste the key into its room key setting.

Its other settings choose:

- How much of each meeting it shows: the title and organizer, only the organizer, or only that the room is busy.
- Whether it shows meeting agendas.
- Whether it shows the QR code.
- Whether its clock is 12-hour or 24-hour.

The widget never shows more of a meeting than the room's privacy setting in Board allows, whatever its own settings say. To change that, change **Door displays and the room's QR code show** in the room's settings in Board. See [Privacy](../guide/meeting-rooms/rooms.md#privacy).

Give the widget the whole page, so the room's status can be read from across a corridor. It fits smaller spaces too, with less on it.

## 3. Keep it up to date

Plug the frame in and put it in **Power Intensive Mode**. Board then refreshes the frame within seconds when a booking changes, and as each meeting starts and ends. See Blotch's guide to [buttons and modes](https://docs.blotch.app/frame/buttons-and-modes).

In **Standard Mode** the frame sleeps between updates, so it shows the room as it was at its last update. If you run it on battery, set the page to update as often as your Blotch plan allows. See [refresh intervals](https://docs.blotch.app/frame/schedule-pages#refresh-intervals).

## What the frame shows

- **Free**, **Busy** or **Check in**, in large letters, and when that changes.
- The meeting on now, or the next one: its time, title and organizer, as the settings allow, and its agenda when the organizer chose to show it.
- The rest of the day's bookings.
- The QR code, which opens the room's page in Board. Its caption says what scanning it does: **Scan to book**, **Scan to check in** or **Scan to extend or book**.
- How many seats the room has, and when the frame last heard from Board.

**Check in** shows when the room asks people to check in and nobody has yet. If nobody checks in in time, Board gives the room back, and the frame shows it free. See [Check in](../guide/meeting-rooms/check-in.md).

People can book the room from the QR code when the room allows booking at the door. See [Room settings](../guide/meeting-rooms/rooms.md).

## Next

- [How live updates work](./live-updates.md)
- [Troubleshooting](./troubleshooting.md)
- Blotch's own guide: [Show a meeting room's schedule by its door](https://docs.blotch.app/frame/meeting-room-display)
