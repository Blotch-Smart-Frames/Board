import { describe, expect, it } from "vitest";
import { doorToken, verifyDoorToken } from "./door-token";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 13, 9, 0);
const input = { secret: "door-secret", officeId: "o1", roomId: "r1", version: 0 };

describe("door tokens", () => {
  it("accepts today's and yesterday's daily token, but not older ones", () => {
    const today = doorToken(input, "daily", NOW);
    expect(today).toMatch(/^d[\w-]{32}$/);
    expect(verifyDoorToken(input, today, NOW)).toBe(true);
    expect(verifyDoorToken(input, today, NOW + DAY)).toBe(true);
    expect(verifyDoorToken(input, today, NOW + 2 * DAY)).toBe(false);
  });

  it("accepts the printed token on any day", () => {
    const printed = doorToken(input, "printed", NOW);
    expect(printed).toMatch(/^p[\w-]{32}$/);
    expect(verifyDoorToken(input, printed, NOW + 400 * DAY)).toBe(true);
  });

  it("stops accepting every token once the room's version changes", () => {
    const daily = doorToken(input, "daily", NOW);
    const printed = doorToken(input, "printed", NOW);
    const rotated = { ...input, version: 1 };
    expect(verifyDoorToken(rotated, daily, NOW)).toBe(false);
    expect(verifyDoorToken(rotated, printed, NOW)).toBe(false);
  });

  it("ties tokens to the room and the secret", () => {
    const token = doorToken(input, "printed", NOW);
    expect(verifyDoorToken({ ...input, roomId: "r2" }, token, NOW)).toBe(false);
    expect(verifyDoorToken({ ...input, officeId: "o2" }, token, NOW)).toBe(false);
    expect(verifyDoorToken({ ...input, secret: "other" }, token, NOW)).toBe(false);
  });

  it("rejects malformed tokens", () => {
    expect(verifyDoorToken(input, "", NOW)).toBe(false);
    expect(verifyDoorToken(input, "d", NOW)).toBe(false);
    expect(verifyDoorToken(input, "x".repeat(33), NOW)).toBe(false);
  });
});
