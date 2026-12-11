---
sidebar_position: 4
---

# Build a door display

This guide builds the heart of a door display on the room display API: fetching a room, working out what to show, and keeping it current. It runs anywhere `fetch` does, such as a browser on a tablet by the door, or Node.js driving a screen.

If the display is a Blotch smart frame, you don't need any of this: install the Board Room widget instead. See [Show a room on a Blotch frame](../blotch/door-display.md).

## Before you start

- A [display key](./display-keys.md) for the room. To try things out first, use `bdk_demo`.
- Somewhere to keep the key that people walking past can't read. On a shared screen, load it from the device's settings rather than writing it into a page's source.

## 1. Fetch the room

Ask for the room with the key, and send the last answer's `ETag` so Board can answer `304 Not Modified` when nothing has changed. Keep the last good answer, so the display has something to show when Board can't be reached.

```ts title="display.ts"
const DISPLAY_URL = 'https://board-by-blotch.web.app/api/v1/rooms/display';

type DisplayState = {
  payload: RoomDisplayPayload | null;
  etag: string | null;
  fetchedAt: number | null;
  error: string | null;
};

export const initialState: DisplayState = {
  payload: null,
  etag: null,
  fetchedAt: null,
  error: null,
};

export async function fetchRoom(key: string, last: DisplayState): Promise<DisplayState> {
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  if (last.etag) headers['If-None-Match'] = last.etag;
  try {
    const response = await fetch(DISPLAY_URL, { headers });
    if (response.status === 304) return { ...last, fetchedAt: Date.now(), error: null };
    const body = await response.json();
    if (!response.ok) return { ...last, error: body.error?.code ?? 'server_error' };
    return {
      payload: body,
      etag: response.headers.get('ETag'),
      fetchedAt: Date.now(),
      error: null,
    };
  } catch {
    return { ...last, error: 'offline' };
  }
}
```

The types are in [the endpoint's reference](./room-display.md#roomdisplaypayload).

## 2. Work out what to show

The answer's `timeline` already says what the room's status is at every moment from now on, so the display never has to work it out from the bookings. Pick the last entry that has started, then look up its meetings by index:

```ts title="display.ts"
function entryAt(payload: RoomDisplayPayload, at: number) {
  let entry = payload.timeline[0];
  for (const candidate of payload.timeline) {
    if (candidate.from <= at) entry = candidate;
  }
  return entry;
}

function clock(time: number, timeZone: string) {
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(time);
}

export function describeRoom(payload: RoomDisplayPayload, at = Date.now()) {
  const { timeZone } = payload.room;
  const entry = entryAt(payload, at);
  const current = entry.current === null ? null : payload.bookings[entry.current];
  const next = entry.next === null ? null : payload.bookings[entry.next];

  const headline = { free: 'Free', busy: 'Busy', 'check-in': 'Check in' }[entry.status];
  const until =
    entry.until === null
      ? null
      : entry.status === 'check-in'
        ? `Check in by ${clock(entry.until, timeZone)}`
        : `Until ${clock(entry.until, timeZone)}`;
  const meeting = (booking: PublicBooking | null) =>
    booking && {
      time: `${clock(booking.start, timeZone)} – ${clock(booking.end, timeZone)}`,
      title: booking.title ?? (booking.organizer ? `Booked by ${booking.organizer}` : 'Booked'),
      agenda: booking.agenda,
    };

  return { room: payload.room.name, headline, until, now: meeting(current), next: meeting(next) };
}
```

For the demo room, while its first meeting is on, `describeRoom` returns something like:

```json
{
  "room": "Demo room",
  "headline": "Busy",
  "until": "Until 2:00 PM",
  "now": {
    "time": "1:00 PM – 2:00 PM",
    "title": "Design review",
    "agenda": ["New sign-up flow", "Empty states", "Dark mode colors"]
  },
  "next": { "time": "2:30 PM – 3:00 PM", "title": "1:1", "agenda": [] }
}
```

A few things to keep in mind:

- **Show times in the room's time zone**, `room.timeZone`, not the device's.
- **Show what comes back.** Board has already hidden what the room's privacy setting keeps private: a `null` title means "don't show a title".
- **Check in** means a meeting has started in a room that needs check-in, and nobody has checked in yet. Point people at the QR code: if nobody checks in by `until`, Board gives the room back.

## 3. Draw the QR code

Draw `actionUrl` as a QR code with any QR code library. With [`qrcode`](https://www.npmjs.com/package/qrcode) from npm, in a browser:

```ts
import QRCode from 'qrcode';

image.src = await QRCode.toDataURL(payload.actionUrl, { margin: 1, width: 320 });
```

The URL changes every day, so draw it from each new answer. Never add the display key to it.

## 4. Keep it current

Fetch every 30 to 60 seconds, and redraw more often than that, so the status changes the moment a meeting starts or ends, even between fetches:

```ts title="main.ts"
import { describeRoom, fetchRoom, initialState } from './display';

const key = loadDisplayKey(); // From the device's settings.
let state = initialState;

function render() {
  if (!state.payload) {
    showMessage(state.error === 'invalid_key' ? 'Display key not recognized' : 'Loading…');
    return;
  }
  showRoom(describeRoom(state.payload));
  showStaleNote(state.error ? state.fetchedAt : null); // "Offline · as of 2:41 PM"
}

async function refresh() {
  state = await fetchRoom(key, state);
  render();
}

refresh();
setInterval(refresh, 45_000);
setInterval(render, 10_000);
```

`loadDisplayKey`, `showMessage`, `showRoom` and `showStaleNote` are yours to write for your screen.

If your display sleeps between updates, wake it at least every `refreshAfterSeconds` so its QR code doesn't go stale, and draw the timeline entry for the moment the screen will be seen, not the moment it was drawn.

## 5. Handle errors

| `error`                   | What to show                                                                                    |
| ------------------------- | ----------------------------------------------------------------------------------------------- |
| `invalid_key`             | The key was revoked or mistyped. Ask for a new one, made in the room's **Door display** dialog. |
| `not_found`               | The room was deleted in Board.                                                                  |
| `rate_limited`            | Keep the last answer and fetch less often.                                                      |
| `server_error`, `offline` | Keep the last answer, marked with when it's from, and try again at the next fetch.              |

## Checklist

- [ ] The key is kept out of URLs, QR codes and page sources.
- [ ] Times are shown in `room.timeZone`.
- [ ] The status comes from `timeline`, and is redrawn between fetches.
- [ ] Fetches send `If-None-Match`, every 30 to 60 seconds.
- [ ] The QR code is drawn from each answer's `actionUrl`.
- [ ] When Board can't be reached, the last answer stays up, marked with its time.
