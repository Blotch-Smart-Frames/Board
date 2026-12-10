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
