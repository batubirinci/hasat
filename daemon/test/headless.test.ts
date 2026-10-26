import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acceptLanguages, headlessLang, launchOptions, refreshStaleWorker, sessionCookies, toPlaywrightCookie, withoutHeadless, type UaBrowser } from "../src/headless";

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

  it("the page language is en-US, not the OS locale: --lang, unless HASAT_HEADLESS_LANG names another BCP-47 tag", () => {
    const cfg = { home: "/h", port: 1, token: "t", extensionDir: "/ext" };
    const warn = vi.fn();
    expect(headlessLang(undefined, warn)).toBe("en-US");
    expect(headlessLang("de-DE", warn)).toBe("de-DE");
    expect(headlessLang("de-de", warn)).toBe("de-DE"); // the canonical case
    expect(headlessLang("zh-Hant-TW", warn)).toBe("zh-Hant-TW");
    expect(warn).not.toHaveBeenCalled();
    for (const bad of ["english", "de_DE", "de DE", "--lang=x", "12", "de-"]) expect(headlessLang(bad, warn), bad).toBe("en-US");
    expect(warn).toHaveBeenCalledTimes(6);
    expect(warn.mock.calls[0][0]).toMatch(/HASAT_HEADLESS_LANG.*"english".*en-US/);
    // --lang is the UI language, --accept-lang what the pages and requests carry (macOS ignores --lang for those): the tag, then its
    // language subtag, as a real Chrome sends and navigator.languages lists them
    expect(launchOptions(cfg).args).toEqual(expect.arrayContaining(["--lang=en-US", "--accept-lang=en-US,en"]));
    const de = launchOptions(cfg, undefined, "de-DE").args;
    expect(de).toEqual(expect.arrayContaining(["--lang=de-DE", "--accept-lang=de-DE,de"]));
    expect(de.filter((a) => /^--(accept-)?lang/.test(a))).toHaveLength(2);
    expect(acceptLanguages("zh-Hant-TW")).toBe("zh-Hant-TW,zh");
    expect(acceptLanguages("fr")).toBe("fr"); // no subtag to add
  });

  it("HASAT_HEADLESS_LANG is read once per process and a bad one warned about once, not at every launch", async () => {
    const cfg = { home: "/h", port: 1, token: "t", extensionDir: "/ext" };
    const before = process.env.HASAT_HEADLESS_LANG;
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.resetModules();
      process.env.HASAT_HEADLESS_LANG = "english";
      const m = await import("../src/headless");
      expect(m.launchOptions(cfg).args).toContain("--lang=en-US");
      m.launchOptions(cfg);
      m.launchOptions(cfg);
      expect(err).toHaveBeenCalledTimes(1);
      process.env.HASAT_HEADLESS_LANG = "de-DE"; // changed after the first read: the process keeps what it read
      expect(m.launchOptions(cfg).args).toContain("--lang=en-US");
      vi.resetModules();
      expect((await import("../src/headless")).launchOptions(cfg).args).toContain("--lang=de-DE"); // a new process reads it again
    } finally {
      err.mockRestore();
      if (before === undefined) delete process.env.HASAT_HEADLESS_LANG;
      else process.env.HASAT_HEADLESS_LANG = before;
    }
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

  it("drops the profile's cached extension worker when the extension build changes, keeps it otherwise", () => {
    const root = mkdtempSync(join(tmpdir(), "hasat-sw-"));
    const ext = join(root, "ext");
    const profile = join(root, "profile");
    const worker = join(profile, "Default", "Service Worker");
    mkdirSync(ext);
    writeFileSync(join(ext, "manifest.json"), "{}");
    writeFileSync(join(ext, "sw.js"), "old");
    mkdirSync(worker, { recursive: true });
    const fingerprint = refreshStaleWorker(profile, ext)!; // no marker yet
    expect(existsSync(worker)).toBe(false);
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    writeFileSync(join(profile, "hasat-extension-build"), fingerprint); // what launch() does after a successful start
    mkdirSync(worker, { recursive: true });
    expect(refreshStaleWorker(profile, ext)).toBe(fingerprint);
    expect(existsSync(worker)).toBe(true); // same build: kept
    writeFileSync(join(ext, "sw.js"), "new");
    expect(refreshStaleWorker(profile, ext)).not.toBe(fingerprint);
    expect(existsSync(worker)).toBe(false);
  });
});

describe("chromeUserAgent: the read is bounded and a transient failure is not remembered", () => {
  const HEADLESS = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/156.0.0.0 Safari/537.36";
  const CHROME = HEADLESS.replace("Headless", "");
  const fake = (userAgent: string) => {
    const close = vi.fn(async () => {});
    return { close, browser: { newBrowserCDPSession: async () => ({ send: async () => ({ userAgent }) }), close } satisfies UaBrowser };
  };
  // the cache is per module: every test starts a fresh one
  const fresh = async () => {
    vi.resetModules();
    return (await import("../src/headless")).chromeUserAgent;
  };
  const stderr = () => vi.spyOn(console, "error").mockImplementation(() => {});
  afterEach(() => vi.restoreAllMocks());

  it("reads once, without Headless, closes the throw-away browser, and remembers the answer", async () => {
    const chromeUserAgent = await fresh();
    const { browser, close } = fake(HEADLESS);
    const launch = vi.fn(async () => browser);
    expect(await chromeUserAgent(launch)).toBe(CHROME);
    expect(await chromeUserAgent(async () => Promise.reject(new Error("must not launch again")))).toBe(CHROME);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("a Chromium that does not say Headless needs no change: undefined, remembered, nothing logged", async () => {
    const chromeUserAgent = await fresh();
    const err = stderr();
    const launch = vi.fn(async () => fake(CHROME).browser);
    expect(await chromeUserAgent(launch)).toBeUndefined();
    expect(await chromeUserAgent(launch)).toBeUndefined();
    expect(launch).toHaveBeenCalledTimes(1);
    expect(err).not.toHaveBeenCalled();
  });

  it("a thrown error gives undefined and one stderr line, and the next call reads again", async () => {
    const chromeUserAgent = await fresh();
    const err = stderr();
    expect(await chromeUserAgent(async () => Promise.reject(new Error("spawn EAGAIN")))).toBeUndefined();
    expect(err).toHaveBeenCalledTimes(1);
    expect(err.mock.calls[0][0]).toContain("spawn EAGAIN");
    expect(await chromeUserAgent(async () => fake(HEADLESS).browser)).toBe(CHROME);
  });

  it("a launch that never answers gives up after the limit; the browser that comes up later is closed", async () => {
    const chromeUserAgent = await fresh();
    const err = stderr();
    let up!: (b: UaBrowser) => void;
    expect(await chromeUserAgent(() => new Promise<UaBrowser>((r) => (up = r)), 20)).toBeUndefined();
    expect(err).toHaveBeenCalledTimes(1);
    expect(err.mock.calls[0][0]).toContain("no answer");
    const { browser, close } = fake(HEADLESS);
    up(browser);
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(await chromeUserAgent(async () => fake(HEADLESS).browser)).toBe(CHROME); // not remembered as undefined
  });

  it("a browser whose CDP session hangs is closed at the limit, without waiting for it", async () => {
    const chromeUserAgent = await fresh();
    stderr();
    const close = vi.fn(() => new Promise<void>(() => {})); // a hung browser's close never returns either
    const hung = { newBrowserCDPSession: () => new Promise<never>(() => {}), close } as UaBrowser;
    expect(await chromeUserAgent(async () => hung, 20)).toBeUndefined();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
