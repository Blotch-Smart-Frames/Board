---
sidebar_position: 2
---

# Rooms and their settings

Owners, admins and room managers add rooms with **Add room** on the office's page, and change one with the edit button on its card.

## About the room

- **Name**, such as "Boardroom".
- **Seats:** how many people it holds.
- **Location**, such as "2nd floor".
- **Facilities:** what's in it. The built-in ones are Display, Projector, Video calls, Speakerphone, Wireless screen sharing, Whiteboard, Phone, Air conditioning and Step-free access. Below them are the office's own.

People find rooms by their facilities, with the filters on the office's page, and assistants find them with `find_free_room`.

### The office's own facilities

Choose **Facilities** on the office's page to add facilities the built-in list doesn't have, such as "Zoom Room". An office can have up to 30 of its own, and a room up to 20. Removing one takes it off every room that has it.

## Privacy

**Door displays and the room's QR code show** sets how much of a meeting people outside the office can see by the door:

- **Meeting title and who booked it**
- **Who booked it** (the starting choice)
- **Only that the room is busy**

People in the office see every booking in full in Board. Door displays, the room's page that its QR code opens, and the [room display API](../../api/index.md) show only what this allows.

## Check-in

Turn on **Give the room back if nobody checks in** to free rooms that people booked and didn't turn up to. Then:

- **Opens before (minutes):** how early people can check in, from 0 to 60 minutes before the meeting. 5 to start with.
- **Release after (minutes):** how long after the meeting starts Board waits for someone to check in, from 1 to 60 minutes. 10 to start with.

See [Check in](./check-in.md).

## Booking at the door

**Let people book from the room's QR code** lets someone standing at the door book the room from its QR code. It's on to start with. Then:

- **Without signing in to Board:** anyone who scans the code can book, giving a name if they like. Off to start with, so people need to sign in, and be in the office, to book.
- **Longest booking:** 15, 30, 45 or 60 minutes.

## Delete a room

Hold the delete button on the room's card. This deletes its bookings, and stops its display keys working.
