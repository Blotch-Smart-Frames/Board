import { logger } from "firebase-functions/v2";
import type { GoogleCalendarAccess, GoogleCalendarOption } from "@blotch/model";

export const CALENDAR_API = "https://www.googleapis.com/calendar/v3";
const REQUEST_TIMEOUT_MS = 10_000;
/** Pages of the calendar list read, at most. Far more calendars than an office links. */
const MAX_CALENDAR_PAGES = 10;

/** A Google API call that failed, with Google's reason when it gave one. */
export class GoogleApiError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | undefined,
  ) {
    super(`Google Calendar request failed (${status}${reason ? ` ${reason}` : ""}).`);
    this.name = "GoogleApiError";
  }
}

type CalendarListEntry = {
  id: string;
  summary?: string;
  summaryOverride?: string;
  primary?: boolean;
  accessRole: GoogleCalendarAccess;
};

type CalendarListPage = { items?: CalendarListEntry[]; nextPageToken?: string };

/** When an event starts or ends: a time, or a whole day (`YYYY-MM-DD`). */
export type EventTime = { dateTime?: string; date?: string };

/** The parts of a Google Calendar event rooms use. */
export type CalendarEvent = {
  id: string;
  status?: "confirmed" | "tentative" | "cancelled";
  summary?: string;
  description?: string;
  visibility?: "default" | "public" | "private" | "confidential";
  transparency?: "opaque" | "transparent";
  start?: EventTime;
  end?: EventTime;
  organizer?: { email?: string; displayName?: string };
  attendees?: { email?: string; self?: boolean; resource?: boolean; responseStatus?: string }[];
  extendedProperties?: { private?: Record<string, string> };
  /** When it last changed, as an RFC 3339 time. */
  updated?: string;
};

type EventsPage = { items?: CalendarEvent[]; nextPageToken?: string };

/** An event Board writes: a booking made in Board. */
export type EventInput = {
  summary: string;
  description?: string;
  start: number;
  end: number;
  /** Ties the event to its booking, so a sync recognizes it as Board's own. */
  boardBookingId: string;
};

/** A push channel Google opened for a calendar's changes. */
export type WatchChannel = { resourceId: string; expiration: number };

export type CalendarClient = {
  /** Calendars the account can see: resources first, then by name. */
  listCalendars(): Promise<GoogleCalendarOption[]>;
  /** Single events (recurring ones expanded) overlapping [timeMin, timeMax). */
  listEvents(calendarId: string, range: { timeMin: number; timeMax: number }): Promise<CalendarEvent[]>;
  /** One event, or null when it's gone. */
  getEvent(calendarId: string, eventId: string): Promise<CalendarEvent | null>;
  /**
   * Adds an event with the given id. Google refuses a second event with the
   * same id, so writing a booking twice can't make two events.
   */
  insertEvent(calendarId: string, event: EventInput & { id: string }): Promise<void>;
  patchEvent(calendarId: string, eventId: string, event: Partial<EventInput>): Promise<CalendarEvent>;
  /** Deletes an event. One already gone counts as deleted. */
  deleteEvent(calendarId: string, eventId: string): Promise<void>;
  /** Asks Google to post to `address` whenever the calendar's events change. */
  watchEvents(
    calendarId: string,
    channel: { id: string; token: string; address: string; ttlSeconds: number },
  ): Promise<WatchChannel>;
  /** Closes a push channel. One already closed counts as closed. */
  stopChannel(channel: { id: string; resourceId: string }): Promise<void>;
};

const RESOURCE_SUFFIX = "@resource.calendar.google.com";
/** Pages of events read, at most. A month of a busy room fits in a few. */
const MAX_EVENT_PAGES = 20;
const EVENT_FIELDS =
  "nextPageToken,items(id,status,summary,visibility,transparency,start,end,organizer(email,displayName),attendees(email,self,resource,responseStatus),extendedProperties,updated)";

const iso = (ms: number) => new Date(ms).toISOString();
const encode = encodeURIComponent;

function eventBody(event: Partial<EventInput>): Record<string, unknown> {
  return {
    ...(event.summary !== undefined && { summary: event.summary }),
    ...(event.description !== undefined && { description: event.description }),
    ...(event.start !== undefined && { start: { dateTime: iso(event.start) } }),
    ...(event.end !== undefined && { end: { dateTime: iso(event.end) } }),
    ...(event.boardBookingId !== undefined && {
      extendedProperties: { private: { boardBookingId: event.boardBookingId } },
    }),
  };
}

function toOption(entry: CalendarListEntry): GoogleCalendarOption {
  return {
    id: entry.id,
    name: entry.summaryOverride || entry.summary || entry.id,
    access: entry.accessRole,
    primary: entry.primary === true,
    isResource: entry.id.endsWith(RESOURCE_SUFFIX),
  };
}

/**
 * A response's JSON. A broken one from a failed request reads as `{}`, as it
 * only needs its status, and so does an empty one when the caller doesn't read
 * the answer (a 204 to a delete). A broken or empty answer to a request that
 * worked, from a call that reads it, is an error: read as `{}`, a listing cut
 * off midway would look like an empty calendar.
 */
async function readBody(response: Response, needed: boolean): Promise<unknown> {
  try {
    const text = await response.text();
    if (text) return JSON.parse(text);
    if (needed && response.ok) throw new Error("Google sent an empty answer");
    return {};
  } catch (error) {
    if (response.ok) throw error;
    return {};
  }
}

/**
 * Google Calendar's REST API through `fetch`, as the account an access token
 * belongs to. Kept to plain requests so tests can stand in for Google.
 */
export function createCalendarClient(fetchFn: typeof fetch, accessToken: string): CalendarClient {
  async function request<T>(
    url: URL | string,
    init: {
      method?: string;
      body?: unknown;
      allow?: number[];
      /** The caller ignores Google's answer, so an empty one is fine. */
      ignoreAnswer?: boolean;
    } = {},
  ): Promise<T> {
    const response = await fetchFn(url, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${accessToken}`,
        ...(init.body !== undefined && { "content-type": "application/json" }),
      },
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = (await readBody(response, !init.ignoreAnswer)) as T & { error?: { errors?: { reason?: string }[] } };
    if (!response.ok && !init.allow?.includes(response.status)) {
      throw new GoogleApiError(response.status, body.error?.errors?.[0]?.reason);
    }
    return body;
  }
  const get = <T>(url: URL) => request<T>(url);
  const eventsUrl = (calendarId: string) => `${CALENDAR_API}/calendars/${encode(calendarId)}/events`;

  return {
    async listCalendars() {
      const calendars: GoogleCalendarOption[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < MAX_CALENDAR_PAGES; page += 1) {
        const url = new URL(`${CALENDAR_API}/users/me/calendarList`);
        url.searchParams.set("maxResults", "250");
        if (pageToken) url.searchParams.set("pageToken", pageToken);
        const body = await get<CalendarListPage>(url);
        calendars.push(...(body.items ?? []).map(toOption));
        pageToken = body.nextPageToken;
        if (!pageToken) break;
      }
      // Bounded so a misbehaving list can't keep the request going, but not silently.
      if (pageToken) logger.warn("Google's calendar list ran past what Board reads", { listed: calendars.length });
      return calendars.sort(
        (a, b) => Number(b.isResource) - Number(a.isResource) || a.name.localeCompare(b.name),
      );
    },

    async listEvents(calendarId, { timeMin, timeMax }) {
      const events: CalendarEvent[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < MAX_EVENT_PAGES; page += 1) {
        const url = new URL(eventsUrl(calendarId));
        url.search = new URLSearchParams({
          singleEvents: "true",
          timeMin: iso(timeMin),
          timeMax: iso(timeMax),
          maxResults: "250",
          fields: EVENT_FIELDS,
          ...(pageToken && { pageToken }),
        }).toString();
        const body = await get<EventsPage>(url);
        events.push(...(body.items ?? []));
        pageToken = body.nextPageToken;
        if (!pageToken) break;
      }
      // Part of a calendar would read as meetings deleted from the rest.
      if (pageToken) throw new Error("Google's event list ran past what Board reads");
      return events;
    },

    async getEvent(calendarId, eventId) {
      const event = await request<CalendarEvent | { id?: undefined }>(
        `${eventsUrl(calendarId)}/${encode(eventId)}`,
        { allow: [404, 410] },
      );
      return event.id ? (event as CalendarEvent) : null;
    },

    async insertEvent(calendarId, { id, ...event }) {
      await request(eventsUrl(calendarId), {
        method: "POST",
        body: { id, ...eventBody(event) },
        allow: [409],
        ignoreAnswer: true,
      });
    },

    patchEvent: (calendarId, eventId, event) =>
      request<CalendarEvent>(`${eventsUrl(calendarId)}/${encode(eventId)}`, {
        method: "PATCH",
        body: eventBody(event),
      }),

    async deleteEvent(calendarId, eventId) {
      await request(`${eventsUrl(calendarId)}/${encode(eventId)}`, { method: "DELETE", allow: [404, 410], ignoreAnswer: true });
    },

    async watchEvents(calendarId, { id, token, address, ttlSeconds }) {
      const body = await request<{ resourceId: string; expiration: string }>(
        `${eventsUrl(calendarId)}/watch`,
        {
          method: "POST",
          body: { id, token, address, type: "web_hook", params: { ttl: String(ttlSeconds) } },
        },
      );
      return { resourceId: body.resourceId, expiration: Number(body.expiration) };
    },

    async stopChannel({ id, resourceId }) {
      await request(`${CALENDAR_API}/channels/stop`, {
        method: "POST",
        body: { id, resourceId },
        allow: [404],
        ignoreAnswer: true,
      });
    },
  };
}
