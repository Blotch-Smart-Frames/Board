---
sidebar_position: 5
---

# Room calendars

Link a room to a Google calendar, such as a Google Workspace room resource, and its bookings stay in step both ways: meetings booked in Google Calendar show in Board and on the door, and meetings booked in Board go onto the room's calendar.

## Connect a Google account

Someone whose role manages offices connects one Google account to the office, and Board reads and writes room calendars as that account.

1. Open the office, and choose **Google Calendar**.
2. Choose **Connect Google account**, and sign in to Google with the account that can see the rooms' calendars, such as a Workspace admin's.
3. Allow Board to see and change those calendars.

Board brings you back to the office, which says **Google account connected. Choose each room's calendar.**

To stop, someone whose role manages offices holds **Hold to disconnect** in the same dialog. If Google stops accepting Board's access, the dialog says so, with **Connect again**.

## Link a room

People whose role manages rooms choose each room's calendar under **Room calendars** in the **Google Calendar** dialog. The list shows every calendar the account can see, marked when it's a room, the account's main calendar, or one it can only read.

- A calendar can be linked to only one room.
- A calendar shared with only free and busy times can't be linked: Board needs to see its events.
- Choose **No calendar** to unlink a room.

## How it syncs

- **From Google to Board:** events on the room's calendar become bookings in Board within moments. Board looks at the calendar from yesterday to 30 days ahead, and checks those days again every half hour. An event further ahead comes in once it's within 30 days.
- **From Board to Google:** meetings booked in Board are added to the room's calendar, unless the account can only read it. A calendar marked **read only** still brings its events into Board.
- **Changes:** meetings that came from Google are changed and cancelled in Google Calendar, not in Board.
- **Private events** show in Board as busy, without their titles.
- **Released meetings:** when Board gives a room back because nobody checked in, it takes a meeting it put on the calendar off again.
