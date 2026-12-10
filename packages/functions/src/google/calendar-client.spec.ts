import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("firebase-functions/v2", () => ({ logger: { warn: vi.fn() } }));

import { logger } from "firebase-functions/v2";
import { CALENDAR_API, createCalendarClient, GoogleApiError } from "./calendar-client";

const page = (items: unknown[], nextPageToken?: string) =>
  new Response(JSON.stringify({ items, nextPageToken }), { status: 200 });

describe("listCalendars", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads every page, and lists rooms first, then by name", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        page(
          [
            { id: "me@example.com", summary: "Me", primary: true, accessRole: "owner" },
            { id: "team@group.calendar.google.com", summary: "Team", summaryOverride: "Alpha team", accessRole: "writer" },
          ],
          "next",
        ),
      )
      .mockResolvedValueOnce(page([{ id: "c_1@resource.calendar.google.com", accessRole: "reader" }]));

    const calendars = await createCalendarClient(fetch, "access-token").listCalendars();

    expect(calendars).toEqual([
      { id: "c_1@resource.calendar.google.com", name: "c_1@resource.calendar.google.com", access: "reader", primary: false, isResource: true },
      { id: "team@group.calendar.google.com", name: "Alpha team", access: "writer", primary: false, isResource: false },
      { id: "me@example.com", name: "Me", access: "owner", primary: true, isResource: false },
    ]);
    const [first, init] = fetch.mock.calls[0] as [URL, RequestInit];
    expect(first.toString()).toBe(`${CALENDAR_API}/users/me/calendarList?maxResults=250`);
    expect(init.headers).toEqual({ authorization: "Bearer access-token" });
    expect((fetch.mock.calls[1]![0] as URL).searchParams.get("pageToken")).toBe("next");
  });

  it("stops after a bounded number of pages, and says when the list was cut short", async () => {
    const fetch = vi.fn(async () => page([{ id: "x", summary: "X", accessRole: "reader" }], "more"));
    await expect(createCalendarClient(fetch, "t").listCalendars()).resolves.toHaveLength(10);
    expect(fetch).toHaveBeenCalledTimes(10);
    expect(logger.warn).toHaveBeenCalledWith("Google's calendar list ran past what Board reads", { listed: 10 });
  });

  it("copes with an empty page", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    await expect(createCalendarClient(fetch, "t").listCalendars()).resolves.toEqual([]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("throws Google's status and reason", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { errors: [{ reason: "insufficientPermissions" }] } }), { status: 403 }),
      )
      .mockResolvedValueOnce(new Response("not json", { status: 502 }));
    const client = createCalendarClient(fetch, "t");

    await expect(client.listCalendars()).rejects.toMatchObject({ status: 403, reason: "insufficientPermissions" });
    const error = await client.listCalendars().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GoogleApiError);
    expect(error).toMatchObject({ status: 502, reason: undefined, message: "Google Calendar request failed (502)." });
  });
});

describe("events", () => {
  const ok = (body: unknown = {}) => new Response(JSON.stringify(body), { status: 200 });
  const failed = (status: number) => new Response("not json", { status });
  const BASE = `${CALENDAR_API}/calendars/room%40example.com/events`;
  const request = (fetch: ReturnType<typeof vi.fn>, index = 0) => {
    const [url, init] = fetch.mock.calls[index] as [URL | string, RequestInit];
    return { url: url.toString(), method: init.method, body: init.body && JSON.parse(init.body as string), headers: init.headers };
  };

  it("lists single events in a range, page by page", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(page([{ id: "a" }], "next"))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));

    const events = await createCalendarClient(fetch, "t").listEvents("room@example.com", {
      timeMin: Date.UTC(2026, 0, 1),
      timeMax: Date.UTC(2026, 0, 2),
    });

    expect(events).toEqual([{ id: "a" }]);
    const first = new URL(request(fetch).url);
    expect(`${first.origin}${first.pathname}`).toBe(BASE);
    expect(Object.fromEntries(first.searchParams)).toMatchObject({
      singleEvents: "true",
      timeMin: "2026-01-01T00:00:00.000Z",
      timeMax: "2026-01-02T00:00:00.000Z",
      maxResults: "250",
    });
    expect(first.searchParams.get("fields")).toContain("extendedProperties");
    expect(new URL(request(fetch, 1).url).searchParams.get("pageToken")).toBe("next");
  });

  it("fails rather than read a broken listing as an empty one", async () => {
    const cutOff = new Response(new ReadableStream({ start: (c) => c.error(new Error("connection reset")) }), {
      status: 200,
    });
    const listing = (response: Response) =>
      createCalendarClient(vi.fn(async () => response), "t").listEvents("c", { timeMin: 0, timeMax: 1 });

    await expect(listing(cutOff)).rejects.toThrow("connection reset");
    await expect(listing(new Response('{"items": [', { status: 200 }))).rejects.toThrow(SyntaxError);
  });

  it("fails rather than read an empty answer as an empty calendar or a deleted event", async () => {
    const client = createCalendarClient(vi.fn(async () => new Response("", { status: 200 })), "t");

    await expect(client.listEvents("c", { timeMin: 0, timeMax: 1 })).rejects.toThrow("Google sent an empty answer");
    await expect(client.getEvent("c", "e1")).rejects.toThrow("Google sent an empty answer");
  });

  it("fails after a bounded number of pages rather than return part of the calendar", async () => {
    const fetch = vi.fn(async () => page([{ id: "a" }], "more"));
    await expect(createCalendarClient(fetch, "t").listEvents("c", { timeMin: 0, timeMax: 1 })).rejects.toThrow(
      "Google's event list ran past what Board reads",
    );
    expect(fetch).toHaveBeenCalledTimes(20);
  });

  it("reads one event, or null once it's gone", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(ok({ id: "e1", summary: "Standup" }))
      .mockResolvedValueOnce(failed(404))
      .mockResolvedValueOnce(failed(410))
      .mockResolvedValueOnce(failed(500));
    const client = createCalendarClient(fetch, "t");

    await expect(client.getEvent("room@example.com", "e1")).resolves.toEqual({ id: "e1", summary: "Standup" });
    expect(request(fetch)).toMatchObject({ url: `${BASE}/e1`, method: "GET" });
    await expect(client.getEvent("room@example.com", "e1")).resolves.toBeNull();
    await expect(client.getEvent("room@example.com", "e1")).resolves.toBeNull();
    await expect(client.getEvent("room@example.com", "e1")).rejects.toThrow(GoogleApiError);
  });

  it("adds an event under Board's id, tagged with its booking, and accepts one already there", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(ok()).mockResolvedValueOnce(failed(409));
    const client = createCalendarClient(fetch, "t");
    const event = {
      id: "abc123",
      summary: "Planning",
      description: "Booked by Ada in Board.",
      start: Date.UTC(2026, 0, 1, 9),
      end: Date.UTC(2026, 0, 1, 10),
      boardBookingId: "b1",
    };

    await client.insertEvent("room@example.com", event);
    await expect(client.insertEvent("room@example.com", event)).resolves.toBeUndefined();

    expect(request(fetch)).toEqual({
      url: BASE,
      method: "POST",
      headers: { authorization: "Bearer t", "content-type": "application/json" },
      body: {
        id: "abc123",
        summary: "Planning",
        description: "Booked by Ada in Board.",
        start: { dateTime: "2026-01-01T09:00:00.000Z" },
        end: { dateTime: "2026-01-01T10:00:00.000Z" },
        extendedProperties: { private: { boardBookingId: "b1" } },
      },
    });
  });

  it("changes only the fields given", async () => {
    const fetch = vi.fn(async () => ok({ id: "e1" }));
    await createCalendarClient(fetch, "t").patchEvent("room@example.com", "e/1", { end: Date.UTC(2026, 0, 1, 11) });
    expect(request(fetch)).toMatchObject({
      url: `${BASE}/e%2F1`,
      method: "PATCH",
      body: { end: { dateTime: "2026-01-01T11:00:00.000Z" } },
    });
  });

  it("deletes an event, and counts one already gone as deleted", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(failed(410))
      .mockResolvedValueOnce(failed(403));
    const client = createCalendarClient(fetch, "t");

    await client.deleteEvent("room@example.com", "e1");
    await client.deleteEvent("room@example.com", "e1");
    expect(request(fetch)).toMatchObject({ url: `${BASE}/e1`, method: "DELETE", headers: { authorization: "Bearer t" } });
    await expect(client.deleteEvent("room@example.com", "e1")).rejects.toThrow("(403)");
  });

  it("opens a push channel and closes it again", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(ok({ resourceId: "res-1", expiration: "1767225600000" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(failed(404));
    const client = createCalendarClient(fetch, "t");

    await expect(
      client.watchEvents("room@example.com", { id: "ch-1", token: "tok", address: "https://board.test/hook", ttlSeconds: 60 }),
    ).resolves.toEqual({ resourceId: "res-1", expiration: 1767225600000 });
    expect(request(fetch)).toMatchObject({
      url: `${BASE}/watch`,
      method: "POST",
      body: { id: "ch-1", token: "tok", address: "https://board.test/hook", type: "web_hook", params: { ttl: "60" } },
    });

    await client.stopChannel({ id: "ch-1", resourceId: "res-1" });
    await client.stopChannel({ id: "ch-1", resourceId: "res-1" });
    expect(request(fetch, 1)).toMatchObject({
      url: `${CALENDAR_API}/channels/stop`,
      method: "POST",
      body: { id: "ch-1", resourceId: "res-1" },
    });
  });
});
