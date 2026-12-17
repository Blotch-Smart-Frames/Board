# Meeting rooms

## Offices

Rooms belong to an office, and each office to an organization, apart from any board, so a company's rooms aren't tied to one project. Everyone in the organization sees its offices. `list_offices` gives each office's time zone, its `organization`, and whether the user's role there lets them book rooms (`canBook`) and set rooms up (`canManageRooms`).

What someone can do comes from their role's permissions in the organization:

| Permission                 | Lets them                                                                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Manage offices             | Create offices, change their name and time zone, connect Google Calendar, and delete them.                                              |
| Manage rooms               | Add, change and remove rooms, make door display keys, link rooms to Google calendars, and keep the office's list of its own facilities. |
| Book rooms                 | Book rooms, and change or cancel their own bookings.                                                                                    |
| Manage everyone's bookings | Change or cancel any booking.                                                                                                           |
| Add people from outside    | Ask people outside the organization to meetings, who are then marked `external`.                                                        |

Owners and admins hold them all; room managers manage rooms, book and add people from outside; members book and add people from outside. Who's in an organization, and their roles, change in the app, never through the MCP server.

## Rooms

Each room has a name, a number of seats, where it is, its facilities, and these settings, which people whose role manages rooms change in the app. Facilities are the built-in ones (`display`, `projector`, `video-call`, `speakerphone`, `screen-sharing`, `whiteboard`, `phone`, `air-conditioning`, `step-free-access`), plus any the office added itself, such as a Zoom Room, which `list_rooms` names under `customFacilities`:

- **Privacy:** how much of a booking the door display and the room's QR code page show: the meeting's title and who booked it, only who booked it (the default for a new room), or only that the room is busy. People in the office see every booking in the app.
- **Check-in:** whether people must check in, or the room is given back. Off by default.
- **Booking at the door:** whether people can book the room from its QR code, for how long at most (15 to 60 minutes), and whether they need to sign in to Board to do it.
- **Google calendar:** the calendar the room's bookings sync with, if any.

## Bookings

A booking lasts up to 12 hours and starts up to a year ahead. It fails if any of its time is taken; back-to-back bookings are fine. Bookings come from three places:

- **Board:** the app, or an assistant with `book_room`.
- **Google Calendar:** events on the room's linked calendar.
- **The door:** someone scanning the room's QR code.

A booking ends one of four ways: it runs its course, it's cancelled, someone ends it early, or Board releases it because nobody checked in.

Through the MCP server you can book, cancel a booking that hasn't started, and set a meeting's agenda and action items. Checking in, extending a meeting and ending it early happen in the app or at the door.

## Check-in and giving rooms back

When a room needs check-in, someone checks in to each meeting in the app or from the QR code at the door. Check-in opens a few minutes before the meeting starts (5 by default). If nobody has checked in a few minutes after it starts (10 by default), Board gives the room back: the meeting is released, its time is free to book, and the door display shows the room free. A meeting Board put on a Google calendar is removed there too.

## Google Calendar

Someone whose role manages offices connects a Google account to the office in the app. Someone whose role manages rooms then links each room to a calendar that account can see, such as a Google Workspace room resource.

- Meetings booked in Board go onto the room's calendar when the account can make changes to it. A calendar the account can only read (shown as "read only" when linking it) still brings its events into Board, but Board doesn't add meetings to it.
- Board keeps the calendar from yesterday to 30 days ahead: events added there in Google appear in Board within moments, and Board checks those days again every half hour. An event further ahead comes in once it's within 30 days.
- Meetings that came from Google are changed and cancelled in Google Calendar, not in Board.
- A private Google event shows in Board as busy, without its title.

## Agendas and action items

- **An agenda** is up to 10 tasks from one board, in the order to discuss them. Only the person who booked the meeting, or someone whose role manages everyone's bookings, can set it, until the meeting ends. Everyone in the office's organization can see the tasks' titles, and the door display shows them only if the organizer turned that on (`showOnDisplay`) and the room shows meeting titles.
- **Action items** become new tasks on a board, up to 30 for each meeting: by default on the agenda's board, at the bottom of its first list that isn't archival. The 20-task limit of a list applies. They're also listed on the booking, so the meeting keeps a record of what came out of it.

Both check that the user can open the board.
