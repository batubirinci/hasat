import { describe, expect, it } from "vitest";
import { toPlaywrightCookie } from "../src/headless";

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
});
