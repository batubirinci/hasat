import { describe, expect, it } from "vitest";
import { launchOptions, sessionCookies, toPlaywrightCookie, withoutHeadless } from "../src/headless";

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

  it("identifies as Chrome: --user-agent carries the user agent without Headless, and is left out when there is none", () => {
    const cfg = { home: "/h", port: 1, token: "t", extensionDir: "/ext" };
    const ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/156.0.0.0 Safari/537.36";
    expect(withoutHeadless(ua)).toBe("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36");
    expect(launchOptions(cfg, withoutHeadless(ua)).args).toContain(`--user-agent=${withoutHeadless(ua)}`);
    expect(launchOptions(cfg).args.some((a) => a.startsWith("--user-agent"))).toBe(false);
  });

  it("use_session: a run removes only the cookies it added; one a concurrent run also added stays until that run ends", async () => {
    const added: string[] = [];
    const cleared: { name: string; domain: RegExp; path: string }[] = [];
    const ctx = {
      addCookies: async (cs: { name: string }[]) => void added.push(...cs.map((c) => c.name)),
      clearCookies: async (f: { name: string; domain: RegExp; path: string }) => void cleared.push(f),
    };
    let live: typeof ctx | null = null;
    const jar = sessionCookies(() => live as never);
    const c = (name: string, domain: string) => ({ name, value: "v", domain, path: "/", secure: true, httpOnly: true, sameSite: "lax" as const });
    await expect(jar.add([c("sid", ".shop.test")])).rejects.toThrow(/not running/);
    live = ctx;
    const runA = [c("sid", ".shop.test"), c("pref", "shop.test")];
    const runB = [c("sid", ".shop.test")];
    await jar.add(runA);
    await jar.add(runB);
    expect(added).toEqual(["sid", "pref", "sid"]);
    await jar.remove(runA);
    expect(cleared.map((f) => f.name)).toEqual(["pref"]);
    await jar.remove(runB);
    expect(cleared.map((f) => f.name)).toEqual(["pref", "sid"]);
    const sid = cleared[1];
    expect(sid.path).toBe("/");
    expect(["shop.test", ".shop.test", "evilshop.test", ".a.shop.test"].map((dm) => sid.domain.test(dm))).toEqual([true, true, false, false]);
  });
});
