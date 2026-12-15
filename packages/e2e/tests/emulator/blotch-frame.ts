/**
 * Plays a Blotch frame on a meeting room's door: a frame with Blotch's Board Room widget installed,
 * reading the room from Board's display API, and the pushes Board sends it when the room changes.
 *
 * The widget's side of the exchange is fixed by Blotch, so the requests here are the ones the widget
 * makes, word for word: a GET of the display path with the room's display key as a Bearer token,
 * asking for JSON, and with the frame's widget hook URL in `X-Blotch-Hook-Url`. Board calls that URL
 * whenever the room changes, which the Blotch stand-in records.
 */
import { randomUUID } from "node:crypto";

import { type RoomDisplayPayload, type RoomTimelineEntry } from "@blotch/model";
import { type APIRequestContext, type APIResponse } from "@playwright/test";

import { BLOTCH_LIVE_TEST_URL, HOSTING_URL } from "./constants";
import { assertOk, queryDocuments } from "./firestore";

/**
 * Where the widget reads a room, on the Hosting origin, as production's Hosting serves it.
 */
export const DISPLAY_URL = `${HOSTING_URL}/api/v1/rooms/display`;

/**
 * The host Blotch's widget hook URLs point at. The compose file points it at the Blotch stand-in
 * inside the stack, so the functions call the address a real frame sends, unchanged.
 */
const WIDGET_HOOK_ORIGIN = "https://live.blotch.app";

/**
 * How often {@link waitForPush} asks the stand-in again.
 */
const POLL_INTERVAL_MS = 500;

/**
 * How long Board gathers a room's changes into one push.
 */
const PUSH_WINDOW_MS = 10_000;

/**
 * Leeway for the emulator container's clock, which Board's windows are measured by, running a
 * little apart from the suite's.
 */
const CLOCK_LEEWAY_MS = 1_000;

/**
 * How long a change made just before {@link waitForNextPushWindow} is given for its push to be
 * queued, so that it falls in an earlier window than the change after the wait.
 */
const QUEUE_LEEWAY_MS = 3_000;

/**
 * A frame with the Board Room widget installed, with ids of its own, so what Board pushes to it is
 * the test's alone to read.
 */
export type BlotchFrame = {
  readonly deviceUid: string;
  readonly installedWidgetUid: string;
  /**
   * The widget hook URL Blotch hands the installed widget, built as Blotch builds it.
   */
  readonly hookUrl: string;
};

/**
 * A push Board sent a frame, as the stand-in recorded it.
 */
export type Push = {
  readonly deviceUid: string;
  readonly installedWidgetUid: string;
  readonly method: string;
  /**
   * When it arrived, in epoch milliseconds.
   */
  readonly at: number;
};

/**
 * A frame no other test shares.
 */
export function newBlotchFrame(): BlotchFrame {
  const deviceUid = `frame-${randomUUID()}`;
  const installedWidgetUid = `install-${randomUUID()}`;
  return {
    deviceUid,
    installedWidgetUid,
    hookUrl: `${WIDGET_HOOK_ORIGIN}/hook/frame/${encodeURIComponent(deviceUid)}/widget/${encodeURIComponent(installedWidgetUid)}`,
  };
}

/**
 * Reads a room's display as the Board Room widget does on `frame`. Without a frame, it reads as the
 * widget does in a preview, which has no hook URL to send.
 *
 * @param headers - Anything the widget would send besides, such as `If-None-Match`.
 */
export function fetchDisplay(
  request: APIRequestContext,
  key: string,
  frame?: BlotchFrame,
  headers: Record<string, string> = {},
): Promise<APIResponse> {
  return request.get(DISPLAY_URL, {
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: "application/json",
      ...(frame ? { "X-Blotch-Hook-Url": frame.hookUrl } : {}),
      ...headers,
    },
  });
}

/**
 * Reads a room's display as {@link fetchDisplay} does, and resolves to the payload, failing unless
 * Board served one.
 */
export async function readDisplay(
  request: APIRequestContext,
  key: string,
  frame?: BlotchFrame,
): Promise<RoomDisplayPayload> {
  const response = await fetchDisplay(request, key, frame);
  await assertOk(response, "read the room's display");
  return (await response.json()) as RoomDisplayPayload;
}

/**
 * What the display shows the room as at `at`, by default the moment the payload was made: the
 * status of the last stretch of its timeline to have begun by then.
 */
export function statusAt(
  payload: RoomDisplayPayload,
  at: number = payload.generatedAt,
): RoomTimelineEntry["status"] | undefined {
  return [...payload.timeline].reverse().find(({ from }) => from <= at)?.status;
}

/**
 * The push addresses Board holds for a room, which it calls whenever the room changes.
 */
export async function frameHooksOf(
  request: APIRequestContext,
  { officeId, roomId }: { readonly officeId: string; readonly roomId: string },
): Promise<string[]> {
  const hooks = await queryDocuments<{ url: string }>(request, "frameHooks", [
    { fieldPath: "officeId", op: "EQUAL", value: officeId },
    { fieldPath: "roomId", op: "EQUAL", value: roomId },
  ]);
  return hooks.map(({ data }) => data.url);
}

/**
 * Every push Board has sent `frame`, oldest first.
 */
export async function readPushes(request: APIRequestContext, frame: BlotchFrame): Promise<Push[]> {
  const response = await request.get(`${BLOTCH_LIVE_TEST_URL}/__test/pings`, {
    params: { deviceUid: frame.deviceUid },
  });
  await assertOk(response, "read the pushes the Blotch stand-in received");
  return (await response.json()) as Push[];
}

/**
 * Waits for a push window that no earlier change to a room can fall in, so that the next change is
 * pushed on its own.
 *
 * Board queues one push per room per window, for Cloud Tasks to hold until the window has closed,
 * so the one push carries every change made during the window. The Cloud Tasks emulator holds
 * nothing: it runs a task as soon as it is queued, and turns away any later task for the same
 * window as one already queued. So in the stack, the first change in a window is pushed straight
 * away and the rest of that window's changes are not pushed at all.
 *
 * Setting a frame up changes its room too, since a display key is kept on the room, and the
 * trigger that queues the push for it can run late, after the frame has started reading the room.
 * So a test waits for a fresh window before each change it expects pushed, the first included.
 */
export async function waitForNextPushWindow(): Promise<void> {
  const nextWindow = Math.ceil((Date.now() + QUEUE_LEEWAY_MS) / PUSH_WINDOW_MS) * PUSH_WINDOW_MS;
  await new Promise((resolve) => setTimeout(resolve, nextWindow + CLOCK_LEEWAY_MS - Date.now()));
}

/**
 * Waits for Board to push to `frame` after `since`, and resolves to the push.
 *
 * A push goes out through the room's trigger and then Cloud Tasks, so it lands some time after the
 * change that caused it. See {@link waitForNextPushWindow} for a change that follows another.
 *
 * @throws When `timeout` passes first.
 */
export async function waitForPush(
  request: APIRequestContext,
  frame: BlotchFrame,
  { since, timeout }: { readonly since: number; readonly timeout: number },
): Promise<Push> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const push = (await readPushes(request, frame)).find(({ at }) => at >= since);
    if (push) return push;
    if (Date.now() > deadline) {
      throw new Error(`Board pushed nothing to ${frame.deviceUid} within ${timeout} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}
