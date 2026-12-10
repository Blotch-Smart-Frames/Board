import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptToken, encryptToken } from "./token-crypto";

const KEY = randomBytes(32).toString("base64");
const OTHER_KEY = randomBytes(32).toString("base64");

describe("token encryption", () => {
  it("round-trips, with a fresh nonce each time", () => {
    const a = encryptToken("1//refresh-token", KEY, "googleConnections/o1");
    const b = encryptToken("1//refresh-token", KEY, "googleConnections/o1");
    expect(a).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(a).not.toContain("refresh-token");
    expect(a).not.toBe(b);
    expect(decryptToken(a, KEY, "googleConnections/o1")).toBe("1//refresh-token");
  });

  it("refuses another key, another record, or altered data", () => {
    const sealed = encryptToken("secret", KEY, "googleConnections/o1");
    expect(() => decryptToken(sealed, OTHER_KEY, "googleConnections/o1")).toThrow();
    expect(() => decryptToken(sealed, KEY, "googleConnections/o2")).toThrow();
    const [version, iv, tag, data] = sealed.split(".");
    const flipped = Buffer.from(data!, "base64url");
    flipped[0] = flipped[0]! ^ 1;
    expect(() =>
      decryptToken([version, iv, tag, flipped.toString("base64url")].join("."), KEY, "googleConnections/o1"),
    ).toThrow();
  });

  it("refuses anything that isn't an encrypted token", () => {
    for (const sealed of ["", "v1.a.b", "v2.a.b.c", "plain-token"]) {
      expect(() => decryptToken(sealed, KEY, "x")).toThrow("Not an encrypted token.");
    }
  });

  it("refuses a key of the wrong size", () => {
    const short = randomBytes(16).toString("base64");
    expect(() => encryptToken("secret", short, "x")).toThrow("ROOMS_TOKEN_KEY must be 32 bytes");
  });
});
