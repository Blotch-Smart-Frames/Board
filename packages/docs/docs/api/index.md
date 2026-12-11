---
sidebar_position: 1
sidebar_label: Overview
slug: /api
---

# Room display API

Board's room display API gives a door display everything it needs to show one meeting room: whether the room is free, the meeting on now, the rest of the day, and a link for a QR code that books the room or checks in. A [Blotch smart frame](../blotch/index.md) uses it through the Board Room widget, and you can use it to build any other kind of display: a tablet by the door, a lobby screen, or a status light.

It's read-only and covers one room per key. To book rooms, change tasks or read anything else in Board from code, use the [MCP server](../mcp/index.md), which acts as a signed-in person.

## Try it

The demo key `bdk_demo` returns made-up bookings around the current time, so you can try the API without a room of your own:

```bash
curl https://board-by-blotch.web.app/api/v1/rooms/display \
  -H "Authorization: Bearer bdk_demo"
```

```json
{
  "v": 1,
  "generatedAt": 1797017488198,
  "room": { "name": "Demo room", "timeZone": "UTC", "capacity": 8, "checkInRequired": false },
  "window": { "start": 1797013888198, "end": 1797103888198 },
  "bookings": [
    {
      "start": 1797015600000,
      "end": 1797019200000,
      "title": "Design review",
      "organizer": "Alex Kim",
      "checkedIn": true,
      "checkInDeadline": null,
      "agenda": ["New sign-up flow", "Empty states", "Dark mode colors"]
    }
  ],
  "timeline": [
    { "from": 1797013888198, "status": "free", "until": 1797015600000, "current": null, "next": 0 },
    { "from": 1797015600000, "status": "busy", "until": 1797019200000, "current": 0, "next": null }
  ],
  "actionUrl": "https://board-by-blotch.web.app",
  "refreshAfterSeconds": 16112
}
```

The answer above is shortened. [The endpoint's reference](./room-display.md) describes every field.

## Basics

|                    |                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| **Base URL**       | `https://board-by-blotch.web.app/api/v1`                                                            |
| **Authentication** | A room's [display key](./display-keys.md), as a Bearer token: `Authorization: Bearer bdk_...`       |
| **Format**         | JSON. Times are milliseconds since 1970 (UTC).                                                      |
| **Versions**       | The version is in the path (`/v1`) and in each answer's `v` field. Fields may be added within `v1`. |
| **CORS**           | Any origin may call it from a browser.                                                              |
| **Rate limit**     | Keep each key well under 60 requests a minute. Polling every 30 to 60 seconds does.                 |

## Endpoints

| Method | Path                                     | What it does                                      |
| ------ | ---------------------------------------- | ------------------------------------------------- |
| `GET`  | [`/v1/rooms/display`](./room-display.md) | A room's status and bookings, for a door display. |

## Errors

Every failure carries its reason in the body as well as in the HTTP status, because some display platforms can't read the status:

```json
{
  "error": {
    "code": "invalid_key",
    "message": "Display key not recognized. Create a new one in the room's settings in Board."
  }
}
```

| Status | `error.code`   | Meaning                                                  |
| ------ | -------------- | -------------------------------------------------------- |
| 401    | `invalid_key`  | No key, or a key that was revoked or mistyped.           |
| 404    | `not_found`    | The room was deleted, or there's no such endpoint.       |
| 429    | `rate_limited` | Too many requests with this key. Poll less often.        |
| 500    | `server_error` | Something went wrong in Board. Try again a little later. |

`message` is written for people, and may change. Check `code` in your code.

## Next

- [Get a display key](./display-keys.md) for a room.
- Read [the endpoint's reference](./room-display.md).
- [Build a door display](./build-a-display.md), step by step.
