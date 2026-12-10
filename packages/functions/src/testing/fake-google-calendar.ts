import { vi } from "vitest";
import { CALENDAR_API, type CalendarEvent } from "../google/calendar-client";
import { GOOGLE_TOKEN_URL } from "../google/oauth";

type Call = { method: string; path: string; body?: unknown };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const timeOf = (time: CalendarEvent["start"]) =>
  time?.dateTime ? Date.parse(time.dateTime) : Date.parse(`${time?.date}T00:00:00Z`);

/**
 * A Google Calendar API in memory: calendars of events, push channels and
 * a token endpoint that always hands out an access token. Events listed
 * overlap the requested range; deleted ones stay as `cancelled`, as in
 * Google, so their ids can't be used again.
 */
export function createFakeGoogleCalendar(now: () => number = Date.now) {
  const calendars = new Map<string, Map<string, CalendarEvent>>();
  const calls: Call[] = [];
  const channels: { calendarId: string; id: string; token: string; address: string }[] = [];
  const stopped: { id: string; resourceId: string }[] = [];
  /** Makes the next request to a path containing `match` fail with `status`. */
  const failures: { match: string; status: number; reason?: string }[] = [];

  const calendar = (id: string) => {
    if (!calendars.has(id)) calendars.set(id, new Map());
    return calendars.get(id)!;
  };

  function addEvent(calendarId: string, event: CalendarEvent): CalendarEvent {
    const stored = { status: "confirmed" as const, updated: new Date(now()).toISOString(), ...event };
    calendar(calendarId).set(event.id, stored);
    return stored;
  }

  function fromBody(body: Record<string, unknown>): Partial<CalendarEvent> {
    return { ...body, updated: new Date(now()).toISOString() } as Partial<CalendarEvent>;
  }

  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (url.toString() === GOOGLE_TOKEN_URL) return json({ access_token: "at", expires_in: 3599 });
    const path = url.pathname.replace(new URL(CALENDAR_API).pathname, "");
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ method, path: decodeURIComponent(path), ...(body && { body }) });

    const failure = failures.findIndex(({ match }) => decodeURIComponent(path).includes(match));
    if (failure >= 0) {
      const [{ status, reason }] = failures.splice(failure, 1) as [(typeof failures)[number]];
      return json({ error: { errors: reason ? [{ reason }] : [] } }, status);
    }

    if (path === "/channels/stop") {
      stopped.push(body as { id: string; resourceId: string });
      return new Response(null, { status: 204 });
    }
    const match = /^\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(path);
    if (!match) throw new Error(`Unexpected request to ${url}`);
    const events = calendar(decodeURIComponent(match[1]!));
    const eventId = match[2] && decodeURIComponent(match[2]);

    if (eventId === "watch" && method === "POST") {
      const { id, token, address } = body as { id: string; token: string; address: string };
      channels.push({ calendarId: decodeURIComponent(match[1]!), id, token, address });
      return json({ id, resourceId: `resource-${channels.length}`, expiration: String(now() + 7 * 86_400_000) });
    }
    if (!eventId && method === "GET") {
      const timeMin = Date.parse(url.searchParams.get("timeMin")!);
      const timeMax = Date.parse(url.searchParams.get("timeMax")!);
      const items = [...events.values()].filter(
        (event) =>
          event.status !== "cancelled" && timeOf(event.end) > timeMin && timeOf(event.start) < timeMax,
      );
      return json({ items });
    }
    if (!eventId && method === "POST") {
      const id = body!["id"] as string;
      if (events.has(id)) return json({ error: { errors: [{ reason: "duplicate" }] } }, 409);
      events.set(id, { status: "confirmed", ...(fromBody(body!) as CalendarEvent) });
      return json(events.get(id));
    }
    const event = eventId ? events.get(eventId) : undefined;
    if (!event) return json({ error: { errors: [{ reason: "notFound" }] } }, 404);
    if (method === "GET") return json(event);
    if (event.status === "cancelled") return json({ error: { errors: [{ reason: "deleted" }] } }, 410);
    if (method === "PATCH") {
      events.set(event.id, { ...event, ...fromBody(body!) });
      return json(events.get(event.id));
    }
    if (method === "DELETE") {
      events.set(event.id, { ...event, status: "cancelled", updated: new Date(now()).toISOString() });
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected ${method} ${url}`);
  });

  return {
    fetch,
    calls,
    channels,
    stopped,
    failures,
    addEvent,
    /** The events of a calendar, deleted ones included. */
    events: (calendarId: string) => [...calendar(calendarId).values()],
    event: (calendarId: string, eventId: string) => calendar(calendarId).get(eventId),
    /** Requests that changed something, as "METHOD path". */
    writes: () => calls.filter(({ method }) => method !== "GET").map(({ method, path }) => `${method} ${path}`),
  };
}

export type FakeGoogleCalendar = ReturnType<typeof createFakeGoogleCalendar>;
