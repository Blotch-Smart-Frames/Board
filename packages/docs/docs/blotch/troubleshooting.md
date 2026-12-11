---
sidebar_position: 4
---

# Troubleshooting

## Notices on the frame

| The frame shows                  | What to do                                                                                                                                |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **Room key needed**              | Paste the room's display key into the Board Room widget's settings.                                                                       |
| **Display key not recognized**   | The key was revoked or mistyped. [Make a new one](./door-display.md#1-make-a-display-key-in-board) in Board, and paste it in.             |
| **Room not found**               | The room was deleted in Board. Make a key for another room.                                                                               |
| **Board is busy**                | Board turned the frame away for a moment. The room shows again at the next update.                                                        |
| **Board couldn't load the room** | Board couldn't be reached, and the frame has nothing from the last day to show. It tries again at the next update.                        |
| **Offline · as of** and a time   | Board couldn't be reached, so the frame shows the room as it was then. It keeps doing so for up to a day, and tries again at each update. |

## The frame doesn't change when a booking does

- **Is the frame in Power Intensive Mode?** In Standard Mode it shows changes only at its next scheduled update. See [Power Intensive Mode](./live-updates.md#power-intensive-mode).
- **Is it plugged in?** Power Intensive Mode needs power.
- **Has the widget fetched the room since it was set up?** Board learns where to reach a frame the first time the widget fetches the room, so the first update after setting it up is a scheduled one.
- **Does the room have more than 20 frames?** Board reaches at most 20 frames for each room. The rest show changes at their scheduled updates.

## The frame shows less than the meeting's title

The room's **Door displays and the room's QR code show** setting in Board decides how much of a meeting any door display may show, and the widget's own setting can show less but never more. Check both. See [Privacy](../guide/meeting-rooms/rooms.md#privacy).

## An agenda doesn't show

A meeting's agenda shows on the door only when all of these are true:

- The room's privacy shows meeting titles.
- The person who booked the meeting chose to show the agenda on the door display.
- The widget's settings show agendas.

## The QR code doesn't work

The code on the frame changes every day, and the day before's still works, so a photo of it stops working within two days. Scan the frame itself.

If someone replaced the room's door links with **Hold to replace** in Board, every older code stopped working at once. The frame shows the new one from its next update.
