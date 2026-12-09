import { createHmac, timingSafeEqual } from "node:crypto";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Door links (`/r/:officeId/:roomId?t=<token>`) carry a token that proves the
 * person saw the room's QR code. Tokens aren't stored: each is an HMAC of the
 * room and the room's `doorTokenVersion`, so bumping the version retires them
 * all.
 *
 * - Daily tokens (`d…`) also cover the UTC day. A door display shows a fresh
 *   one each day, and yesterday's still works, so a photo of the QR code stops
 *   working within two days.
 * - Printed tokens (`p…`) don't expire, for a QR code stuck on the door. They
 *   last until an admin rotates the room's links.
 */
export type DoorTokenKind = "daily" | "printed";

export type DoorTokenInput = {
  secret: string;
  officeId: string;
  roomId: string;
  version: number;
};

const PREFIX: Record<DoorTokenKind, string> = { daily: "d", printed: "p" };

function sign(input: DoorTokenInput, scope: string): string {
  return createHmac("sha256", input.secret)
    .update(`${input.officeId}\n${input.roomId}\n${input.version}\n${scope}`)
    .digest("base64url")
    .slice(0, 32);
}

const epochDay = (now: number) => Math.floor(now / DAY_MS);

/** A token for the room: today's daily one, or the printed one. */
export function doorToken(input: DoorTokenInput, kind: DoorTokenKind, now: number): string {
  const scope = kind === "daily" ? `day:${epochDay(now)}` : "printed";
  return `${PREFIX[kind]}${sign(input, scope)}`;
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Whether `token` is today's or yesterday's daily token, or the printed one. */
export function verifyDoorToken(input: DoorTokenInput, token: string, now: number): boolean {
  const today = epochDay(now);
  const candidates = [
    `d${sign(input, `day:${today}`)}`,
    `d${sign(input, `day:${today - 1}`)}`,
    `p${sign(input, "printed")}`,
  ];
  // Check every candidate, so the time taken doesn't say which kind matched.
  return candidates.map((candidate) => same(candidate, token)).some(Boolean);
}
