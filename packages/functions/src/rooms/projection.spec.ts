import { describe, expect, it } from "vitest";
import type { PublicBooking } from "@blotch/model";
import {
  buildTimeline,
  demoDisplayPayload,
  displayWindow,
  refreshAfterSeconds,
  toDisplayPayload,
  toPublicBooking,
} from "./projection";
import type { BookingDoc, OfficeDoc, RoomDoc } from "./room-data";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.UTC(2026, 9, 13, 9, 0);
const ts = (millis: number) => ({ toMillis: () => millis });

function booking(start: number, end: number, fields: Partial<Record<string, unknown>> = {}): BookingDoc {
  return {
    roomId: "r1",
    title: "Planning",
    organizer: { uid: "u1", name: "Alice", email: "alice@example.com" },
    start: ts(start),
    end: ts(end),
    status: "confirmed",
    source: "board",
    checkInDeadline: null,
    checkedInAt: null,
    endedAt: null,
    ...fields,
  } as unknown as BookingDoc;
}

const publicBooking = (start: number, end: number, extra: Partial<PublicBooking> = {}): PublicBooking => ({
  start,
  end,
  title: null,
  organizer: null,
  checkedIn: false,
  checkInDeadline: null,
  agenda: [],
  ...extra,
});

describe("toPublicBooking", () => {
  it("shows as much as the room's privacy allows", () => {
    const held = booking(NOW, NOW + HOUR, { checkedInAt: ts(NOW), checkInDeadline: ts(NOW + 10 * MINUTE) });
    expect(toPublicBooking(held, "full")).toEqual({
      start: NOW,
      end: NOW + HOUR,
      title: "Planning",
      organizer: "Alice",
      checkedIn: true,
      checkInDeadline: NOW + 10 * MINUTE,
      agenda: [],
    });
    expect(toPublicBooking(held, "organizer")).toMatchObject({ title: null, organizer: "Alice" });
    expect(toPublicBooking(held, "busy")).toMatchObject({ title: null, organizer: null });
  });

  it("shows the agenda only where titles show and the organizer chose to", () => {
    const items = [
      { taskId: "t1", title: "Roadmap" },
      { taskId: "t2", title: "Hiring" },
    ];
    const shown = booking(NOW, NOW + HOUR, { agenda: { boardId: "b1", items, showOnDisplay: true } });
    const kept = booking(NOW, NOW + HOUR, { agenda: { boardId: "b1", items, showOnDisplay: false } });

    expect(toPublicBooking(shown, "full").agenda).toEqual(["Roadmap", "Hiring"]);
    expect(toPublicBooking(shown, "organizer").agenda).toEqual([]);
    expect(toPublicBooking(kept, "full").agenda).toEqual([]);
    expect(toPublicBooking(booking(NOW, NOW + HOUR, { agenda: null }), "full").agenda).toEqual([]);
  });

  it("never shows the organizer's email, and shows an empty title as none", () => {
    const untitled = toPublicBooking(booking(NOW, NOW + HOUR, { title: "" }), "full");
    expect(untitled.title).toBeNull();
    expect(JSON.stringify(untitled)).not.toContain("example.com");
  });
});

describe("buildTimeline", () => {
  it("is free all day with no bookings", () => {
    expect(buildTimeline([], NOW)).toEqual([
      { from: NOW, status: "free", until: null, current: null, next: null },
    ]);
  });

  it("marks every change, merging back-to-back meetings", () => {
    const bookings = [
      publicBooking(NOW + HOUR, NOW + 2 * HOUR, { checkInDeadline: NOW + HOUR + 10 * MINUTE }),
      publicBooking(NOW + 2 * HOUR, NOW + 3 * HOUR),
      publicBooking(NOW - HOUR, NOW - 30 * MINUTE),
    ];
    expect(buildTimeline(bookings, NOW)).toEqual([
      { from: NOW, status: "free", until: NOW + HOUR, current: null, next: 0 },
      { from: NOW + HOUR, status: "check-in", until: NOW + HOUR + 10 * MINUTE, current: 0, next: 1 },
      { from: NOW + HOUR + 10 * MINUTE, status: "busy", until: NOW + 3 * HOUR, current: 0, next: 1 },
      { from: NOW + 2 * HOUR, status: "busy", until: NOW + 3 * HOUR, current: 1, next: null },
      { from: NOW + 3 * HOUR, status: "free", until: null, current: null, next: null },
    ]);
  });

  it("leaves out boundaries that change nothing", () => {
    // Checked in, so the deadline passing changes nothing.
    const bookings = [publicBooking(NOW - HOUR, NOW + HOUR, { checkedIn: true, checkInDeadline: NOW + MINUTE })];
    expect(buildTimeline(bookings, NOW)).toHaveLength(2);
  });
});

describe("displayWindow", () => {
  it("runs from an hour ago to at least a day ahead", () => {
    expect(displayWindow("Europe/London", NOW)).toEqual({ start: NOW - HOUR, end: NOW + 24 * HOUR });
  });

  it("reaches the end of a 25-hour day", () => {
    // Just after midnight on the day London's clocks go back.
    const midnight = Date.UTC(2026, 9, 24, 23, 0);
    expect(displayWindow("Europe/London", midnight).end).toBe(midnight + 25 * HOUR);
  });
});

describe("refreshAfterSeconds", () => {
  it("waits until midnight UTC, at most six hours", () => {
    expect(refreshAfterSeconds(Date.UTC(2026, 9, 13, 23, 0))).toBe(3600);
    expect(refreshAfterSeconds(NOW)).toBe(6 * 3600);
  });
});

describe("toDisplayPayload", () => {
  it("projects the room's bookings and adds its timeline", () => {
    const payload = toDisplayPayload({
      office: { timeZone: "Europe/London" } as OfficeDoc,
      room: { name: "Boardroom", capacity: 8, privacy: "organizer", checkIn: { required: true } } as RoomDoc,
      bookings: [booking(NOW + HOUR, NOW + 2 * HOUR)],
      actionUrl: "https://board.test/r/o1/r1?t=d123",
      now: NOW,
    });
    expect(payload).toMatchObject({
      v: 1,
      generatedAt: NOW,
      room: { name: "Boardroom", timeZone: "Europe/London", capacity: 8, checkInRequired: true },
      window: { start: NOW - HOUR, end: NOW + 24 * HOUR },
      bookings: [{ start: NOW + HOUR, title: null, organizer: "Alice" }],
      actionUrl: "https://board.test/r/o1/r1?t=d123",
      refreshAfterSeconds: 6 * 3600,
    });
    expect(payload.timeline[0]).toMatchObject({ status: "free", until: NOW + HOUR, next: 0 });
  });
});

describe("demoDisplayPayload", () => {
  it("makes up a busy room around now", () => {
    const payload = demoDisplayPayload("https://board.test", NOW + 7 * MINUTE);
    expect(payload.room.name).toBe("Demo room");
    expect(payload.bookings).toHaveLength(3);
    expect(payload.bookings[0]).toMatchObject({ start: NOW - 30 * MINUTE, end: NOW + 30 * MINUTE });
    const now = payload.timeline.filter((entry) => entry.from <= NOW + 7 * MINUTE).at(-1);
    expect(now).toMatchObject({ status: "busy", current: 0 });
    expect(payload.actionUrl).toBe("https://board.test");
  });
});
