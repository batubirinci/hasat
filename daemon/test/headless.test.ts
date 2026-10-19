import { describe, expect, it } from "vitest";
import { launchOptions, toPlaywrightCookie } from "../src/headless";

describe("headless", () => {
  it("session cookies have no expiry (memory only) and Playwright's sameSite", () => {
    expect(toPlaywrightCookie({ name: "a", value: "v", domain: ".s.test", path: "/", secure: false, httpOnly: true, sameSite: "no_restriction" })).toEqual({
      name: "a",
      value: "v",
      domain: ".s.test",
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "None",
      expires: -1,
    });
    expect(toPlaywrightCookie({ name: "b", value: "v", domain: "s.test", path: "/x", secure: true, httpOnly: false, sameSite: "unspecified" }).sameSite).toBe("Lax");
  });

  it("passes the config.json proxy to Chromium", () => {
    const cfg = { home: "/h", port: 1, token: "t", extensionDir: "/ext" };
    expect(launchOptions(cfg)).not.toHaveProperty("proxy");
    const proxy = { server: "socks5://p.test:1080", username: "u", password: "pw" };
    expect(launchOptions({ ...cfg, proxy }).proxy).toEqual(proxy);
  });
});
