import { describe, expect, it } from "vitest";
import { DEFAULT_FRAME_HOOK_HOSTS, parseHookHosts, parseHookUrl } from "./hook-url";

const HOSTS = ["live.blotch.app"];
const VALID = "https://live.blotch.app/hook/frame/device-1/widget/AbC_123";

describe("parseHookUrl", () => {
  it("accepts a Blotch frame widget's push address", () => {
    expect(parseHookUrl(VALID, HOSTS)).toBe(VALID);
    expect(parseHookUrl("https://LIVE.blotch.app/hook/frame/d/widget/w", HOSTS)).toBe(
      "https://live.blotch.app/hook/frame/d/widget/w",
    );
  });

  it.each([
    ["plain http", "http://live.blotch.app/hook/frame/d/widget/w"],
    ["another host", "https://evil.example/hook/frame/d/widget/w"],
    ["a look-alike host", "https://live.blotch.app.evil.example/hook/frame/d/widget/w"],
    ["an IP address", "https://127.0.0.1/hook/frame/d/widget/w"],
    ["credentials", "https://user:pass@live.blotch.app/hook/frame/d/widget/w"],
    ["a port", "https://live.blotch.app:8443/hook/frame/d/widget/w"],
    ["a query", `${VALID}?x=1`],
    ["a fragment", `${VALID}#x`],
    ["another path", "https://live.blotch.app/admin"],
    ["a dot-dot segment", "https://live.blotch.app/hook/frame/d/widget/w/../../x"],
    ["an encoded dot-dot", "https://live.blotch.app/hook/frame/%2e%2e/widget/w"],
    ["an encoded slash", "https://live.blotch.app/hook/frame/d%2Fx/widget/w"],
    ["a trailing slash", `${VALID}/`],
    ["an overlong id", `https://live.blotch.app/hook/frame/${"d".repeat(129)}/widget/w`],
    ["an overlong address", `${VALID}${"a".repeat(600)}`],
    ["something that isn't a URL", "not a url"],
  ])("refuses %s", (_name, raw) => {
    expect(parseHookUrl(raw, HOSTS)).toBeNull();
  });
});

describe("parseHookHosts", () => {
  it("reads comma-separated hosts, falling back to Blotch's", () => {
    expect(parseHookHosts(" live.blotch.app , Staging.Blotch.app ")).toEqual([
      "live.blotch.app",
      "staging.blotch.app",
    ]);
    expect(parseHookHosts(" , ")).toBe(DEFAULT_FRAME_HOOK_HOSTS);
  });
});
