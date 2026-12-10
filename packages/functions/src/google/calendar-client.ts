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

export type CalendarClient = {
  /** Calendars the account can see: resources first, then by name. */
  listCalendars(): Promise<GoogleCalendarOption[]>;
};

const RESOURCE_SUFFIX = "@resource.calendar.google.com";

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
 * Google Calendar's REST API through `fetch`, as the account an access token
 * belongs to. Kept to plain requests so tests can stand in for Google.
 */
export function createCalendarClient(fetchFn: typeof fetch, accessToken: string): CalendarClient {
  async function get<T>(url: URL): Promise<T> {
    const response = await fetchFn(url, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = (await response.json().catch(() => ({}))) as T & {
      error?: { errors?: { reason?: string }[] };
    };
    if (!response.ok) throw new GoogleApiError(response.status, body.error?.errors?.[0]?.reason);
    return body;
  }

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
  };
}
