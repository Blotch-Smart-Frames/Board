---
sidebar_position: 2
---

# Display keys

A display key lets a display read one room's schedule. It's the only credential the room display API takes.

## Make a key

People whose role in the office's organization manages rooms make keys in Board:

1. Open **Rooms**, then the office the room is in.
2. On the room's card, choose the QR code button. **Door display** opens.
3. Under **Display keys**, name the key after the display it's for in **New key for**, such as "Frame by the door". Then choose **Create key**.
4. Choose **Copy**. Board shows the key only once, so paste it where it's going straight away.

A key looks like `bdk_` followed by 43 letters, digits, `-` and `_`. It works until someone revokes it.

## Revoke a key

In the same **Door display** dialog, hold **Revoke** beside the key until it fills. Displays using it get `401 invalid_key` from then on.

**Display keys** lists each key by the name you gave it and its last four characters (`bdk_…a1b2`), so you can tell which display a key belongs to.

## What a key can do

- **One room.** A key reads the schedule of the room it was made for, and nothing else in Board.
- **Read only.** It can't book, check in, or change anything.
- **Privacy applies.** The answer shows only as much of each meeting as the room's privacy setting allows: the title and organizer, only the organizer, or only that the room is busy.

A room can have up to 10 keys. Give each display its own, so you can revoke one without the others.

## Keep keys safe

- Treat a key like a password. Anyone who has it can see the room's bookings, as far as its privacy setting allows.
- Send it in the `Authorization` header only. Never put a key in a URL, a QR code, or a page's source that others can read.
- Board stores only a hash of each key, so a lost key can't be shown again. Make a new one and revoke the old one.

## The demo key

`bdk_demo` works without a room. It returns made-up bookings around the current time, in a room called "Demo room", so you can design and test a display before you have a key. It has no ETag, and its `actionUrl` is Board's home page.
