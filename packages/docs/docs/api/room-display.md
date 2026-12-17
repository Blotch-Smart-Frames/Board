---
sidebar_position: 3
---

# Get a room's display

```http
GET https://board-by-blotch.web.app/api/v1/rooms/display
```

Returns one room's status and bookings, from an hour ago until at least a day ahead, ready for a door display. The room is the one the display key was made for.

## Request

### Headers

| Header              | Required | Value                                                                                                    |
| ------------------- | -------- | -------------------------------------------------------------------------------------------------------- |
| `Authorization`     | Yes      | `Bearer` and the room's [display key](./display-keys.md): `Bearer bdk_...`                               |
| `If-None-Match`     | No       | The `ETag` of the last answer, to get `304 Not Modified` when nothing has changed.                       |
| `X-Blotch-Hook-Url` | No       | Only for Blotch smart frames: where Board pushes changes. See [Live updates](../blotch/live-updates.md). |

There's no request body and no query string.

### Example

```bash
curl https://board-by-blotch.web.app/api/v1/rooms/display \
  -H "Authorization: Bearer $BOARD_DISPLAY_KEY" \
  -H 'If-None-Match: W/"42-1797010000000-1797000000000-0-499171"'
```

## Responses

| Status | When                                                         | Body                                        |
| ------ | ------------------------------------------------------------ | ------------------------------------------- |
| 200    | The room's display.                                          | [`RoomDisplayPayload`](#roomdisplaypayload) |
| 304    | `If-None-Match` named the current `ETag`: nothing's changed. | None                                        |
| 401    | No key, or one that was revoked or mistyped.                 | [Error](./index.md#errors), `invalid_key`   |
| 404    | The key's room was deleted.                                  | [Error](./index.md#errors), `not_found`     |
| 429    | Too many requests with this key.                             | [Error](./index.md#errors), `rate_limited`  |
| 500    | Something went wrong in Board.                               | [Error](./index.md#errors), `server_error`  |

### Response headers

| Header          | Value                                                                                                                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ETag`          | A weak tag, such as `W/"42-1797010000000-1797000000000-0-499171"`. It changes when a booking, the room or its office changes, when the room's door links are replaced, and every hour. Treat it as opaque. |
| `Cache-Control` | `private, max-age=30` on a 200 or 304, and `no-store` on an error.                                                                                                                                         |

## `RoomDisplayPayload`

```ts
type RoomDisplayPayload = {
  v: 1;
  generatedAt: number;
  room: {
    name: string;
    timeZone: string;
    capacity: number;
    checkInRequired: boolean;
  };
  window: { start: number; end: number };
  bookings: PublicBooking[];
  timeline: RoomTimelineEntry[];
  actionUrl: string;
  refreshAfterSeconds: number;
};
```

Every time is in milliseconds since 1970, in UTC. Show times in `room.timeZone`.

| Field                  | Type    | Description                                                                                                                                                                                      |
| ---------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `v`                    | `1`     | The payload's version.                                                                                                                                                                           |
| `generatedAt`          | number  | When Board made this answer.                                                                                                                                                                     |
| `room.name`            | string  | The room's name.                                                                                                                                                                                 |
| `room.timeZone`        | string  | The office's IANA time zone, such as `Europe/London`.                                                                                                                                            |
| `room.capacity`        | number  | How many seats the room has.                                                                                                                                                                     |
| `room.checkInRequired` | boolean | Whether people must check in to keep the room. See [Check in](../guide/meeting-rooms/check-in.md).                                                                                               |
| `window`               | object  | The span `bookings` covers: from an hour before `generatedAt` until 24 hours after it, or the end of the office's day, whichever is later.                                                       |
| `bookings`             | array   | The room's meetings that overlap `window`, earliest first. See [`PublicBooking`](#publicbooking).                                                                                                |
| `timeline`             | array   | The room's status from `generatedAt` on, as stretches in which it doesn't change. See [`RoomTimelineEntry`](#roomtimelineentry).                                                                 |
| `actionUrl`            | string  | The room's page in Board, where people book the room or check in. Draw it as a QR code. It changes every day.                                                                                    |
| `refreshAfterSeconds`  | number  | The longest to wait before fetching again even when nothing changes: up to 6 hours, and never past midnight UTC, when `actionUrl` changes. It's not a polling interval: see [Polling](#polling). |

### `PublicBooking`

A meeting, with the room's privacy setting already applied.

```ts
type PublicBooking = {
  start: number;
  end: number;
  title: string | null;
  organizer: string | null;
  checkedIn: boolean;
  checkInDeadline: number | null;
  agenda: string[];
};
```

| Field             | Type           | Description                                                                                                                                        |
| ----------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start`, `end`    | number         | When the meeting starts and ends.                                                                                                                  |
| `title`           | string or null | The meeting's title. `null` unless the room shows titles, or when the meeting has none.                                                            |
| `organizer`       | string or null | The name of the person who booked it. `null` when the room shows only that it's busy.                                                              |
| `checkedIn`       | boolean        | Whether someone has checked in.                                                                                                                    |
| `checkInDeadline` | number or null | When Board gives the room back if nobody has checked in. `null` when the room doesn't need check-in.                                               |
| `agenda`          | string[]       | The titles of the tasks the meeting is about, in order. Empty unless the room shows titles and the organizer chose to show the agenda on the door. |

### `RoomTimelineEntry`

```ts
type RoomTimelineEntry = {
  from: number;
  status: 'free' | 'busy' | 'check-in';
  until: number | null;
  current: number | null;
  next: number | null;
};
```

| Field     | Type           | Description                                                                                          |
| --------- | -------------- | ---------------------------------------------------------------------------------------------------- |
| `from`    | number         | When this stretch starts. The first entry's `from` is `generatedAt`.                                 |
| `status`  | string         | `free`, `busy`, or `check-in`: a meeting has started, needs check-in, and nobody has checked in yet. |
| `until`   | number or null | When the status changes for good. What it means depends on `status`: see below.                      |
| `current` | number or null | The index in `bookings` of the meeting on now.                                                       |
| `next`    | number or null | The index in `bookings` of the next meeting to start.                                                |

What `until` means:

- **`free`:** when the next meeting starts, or `null` when nothing else is booked in the window.
- **`busy`:** when the room is free again. Back-to-back meetings count as one, so it's the end of the last meeting in the run.
- **`check-in`:** the check-in deadline. If nobody checks in by then, Board gives the room back.

To show the room's status at any moment, use the last entry whose `from` is at or before that moment. A display that draws its screen ahead of time, such as an e-ink frame that updates every few minutes, picks the entry for when the screen will be seen.

```ts
function entryAt(payload: RoomDisplayPayload, at: number): RoomTimelineEntry {
  let entry = payload.timeline[0];
  for (const candidate of payload.timeline) {
    if (candidate.from <= at) entry = candidate;
  }
  return entry;
}
```

## Polling

- **Fetch every 30 to 60 seconds**, so a meeting booked just after a fetch shows within a minute. The timeline carries the room through meetings starting and ending between fetches.
- **Send `If-None-Match`** with the last `ETag`. A `304` costs Board and your display almost nothing.
- **Fetch again after `refreshAfterSeconds`** at the latest, even if your display is otherwise asleep, so its QR code stays current.
- **On an error**, keep showing the last answer with a note of when it's from, and try again at your next fetch. On `429`, wait longer between fetches.

## Privacy

Board applies the room's privacy setting before it answers. Show what comes back, and don't try to fill in what's left out:

| The room shows                    | `title`   | `organizer`   | `agenda`                                      |
| --------------------------------- | --------- | ------------- | --------------------------------------------- |
| The meeting's title and organizer | The title | The organizer | The agenda, if the organizer chose to show it |
| Only the organizer                | `null`    | The organizer | Empty                                         |
| Only that the room is busy        | `null`    | `null`        | Empty                                         |

## The QR code

Draw `actionUrl` as it is. It opens the room's page in Board, where people can see what's on and, as the room's settings allow, book it or check in.

`actionUrl` carries a token that changes every day at midnight UTC, and the day before's still works. That way a photo of an old QR code stops working within two days. Fetch a fresh one rather than printing it, and never add the display key to it.

Someone whose role manages rooms can retire every link to the room at once, printed ones included, with **Hold to replace** under **QR code for the door** in the room's **Door display** dialog. `actionUrl` changes then too, and so does the `ETag`.

## CORS

The endpoint answers browsers' `OPTIONS` requests and allows any origin, with the `Authorization`, `If-None-Match` and `X-Blotch-Hook-Url` request headers. `ETag` is exposed to scripts.
