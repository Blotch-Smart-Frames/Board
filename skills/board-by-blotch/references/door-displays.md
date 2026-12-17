# Door displays

A door display shows one room: whether it's free now and until when, the meeting on now or next, the rest of the day, and a QR code people scan to book the room or check in.

## Display keys

A display reads its room with a display key. People whose role in the office's organization manages rooms make them in the app:

1. Open **Rooms**, then the office.
2. On the room's card, choose the QR code button to open **Door display**.
3. Under **Display keys**, name the key after the display in **New key for**, then choose **Create key**.
4. Copy the key. Board shows it only once.

A key starts with `bdk_` and works until it's revoked in the same dialog. A room can have up to 10, so give each display its own and revoke one without the others. A key reads one room's schedule and nothing else. It can't book.

## On a Blotch smart frame

Install the Board Room widget on a page of the frame and paste the key into its settings. With the frame plugged in and in Power Intensive Mode, Board refreshes it as soon as a booking changes and as each meeting starts and ends. Blotch's guide covers the rest: <https://docs.blotch.app/frame/meeting-room-display>.

## The room display API

Use it to build any other kind of display.

```http
GET https://board-by-blotch.web.app/api/v1/rooms/display
Authorization: Bearer bdk_...
```

The answer is JSON:

```ts
type RoomDisplayPayload = {
  v: 1;
  generatedAt: number; // When Board made this answer.
  room: {
    name: string;
    timeZone: string;
    capacity: number;
    checkInRequired: boolean;
  };
  window: { start: number; end: number }; // The span `bookings` covers: from an hour ago to at least a day ahead.
  bookings: {
    start: number;
    end: number;
    title: string | null; // Null unless the room's privacy shows titles.
    organizer: string | null; // Null when the room's privacy shows only that it's busy.
    checkedIn: boolean;
    checkInDeadline: number | null; // When the room is given back if nobody has checked in.
    agenda: string[]; // Task titles, when the organizer chose to show them.
  }[];
  timeline: {
    from: number;
    status: "free" | "busy" | "check-in";
    until: number | null; // Depends on `status`: see below.
    current: number | null; // Index into `bookings` of the meeting on now.
    next: number | null; // Index into `bookings` of the next meeting.
  }[];
  actionUrl: string; // The room's page for booking and checking in, for a QR code.
  refreshAfterSeconds: number;
};
```

Times are milliseconds since 1970 (UTC); show them in `room.timeZone`.

- **Status:** use the last `timeline` entry whose `from` is at or before the time the screen will be seen. What its `until` means depends on `status`:
  - `free`: when the next meeting starts, or `null` when nothing else is booked in the window.
  - `busy`: when the room is free again. Back-to-back meetings are merged, so it's the end of the last one in the run.
  - `check-in`: the check-in deadline. If nobody checks in by then, Board gives the room back.
- **Privacy is already applied.** Show what comes back, and don't ask for more.
- **The QR code:** draw `actionUrl` as it is. It changes every day, so a photo of an old code stops working; fetch it fresh rather than printing it. Never put the display key in a URL or a QR code.
- **Polling:** fetch every 30 to 60 seconds, so a meeting booked just after a fetch shows within a minute. Send the last `ETag` in `If-None-Match` to get a `304 Not Modified` when nothing changed. `refreshAfterSeconds` is only the longest wait when nothing is booked (up to 6 hours), not a polling interval. Keep to well under 60 requests a minute per key.
- **CORS:** any origin can call it from a browser.
- **Errors** carry the reason in the body as well as the status, for clients that can't see the status:

  | Status | `error.code`   | Meaning                                           |
  | ------ | -------------- | ------------------------------------------------- |
  | 401    | `invalid_key`  | No key, or one that was revoked or mistyped.      |
  | 404    | `not_found`    | The room was deleted.                             |
  | 429    | `rate_limited` | Too many requests with this key. Poll less often. |
  | 500    | `server_error` | Try again later.                                  |

  ```json
  {
    "error": {
      "code": "invalid_key",
      "message": "Display key not recognized. ..."
    }
  }
  ```

- **Previews:** the key `bdk_demo` returns made-up bookings around the current time, for designing a display without a real room.
- **Pushes:** only Blotch frames can ask Board to push changes, by sending their webhook in `X-Blotch-Hook-Url`. Other displays poll.
