// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertRobots, clearRobotsCache, respectsRobots, robotsCheck } from "../src/sw/robots";

let served: Record<string, () => Response> = {};
let calls: string[] = [];
let stored: Record<string, unknown> = {};
beforeEach(() => {
  clearRobotsCache();
  calls = [];
  stored = {};
  vi.stubGlobal("fetch", async (u: string) => {
    calls.push(u);
    const f = served[new URL(u).origin];
    if (!f) throw new TypeError("Failed to fetch");
    return f();
  });
  vi.stubGlobal("chrome", { storage: { local: { get: async (k: string) => ({ [k]: stored[k] }) } } });
});
afterEach(() => vi.unstubAllGlobals());
const text = (body: string, status = 200, type = "text/plain") => () => new Response(body, { status, headers: { "content-type": type } });

describe("robots.txt in the service worker", () => {
  it("rules from a 2xx text: a disallowed path names its rule; one fetch per origin, also for concurrent checks", async () => {
    served = { "https://a.test": text("User-agent: *\nDisallow: /seo/\nCrawl-delay: 3\n") };
    const [x, y] = await Promise.all([robotsCheck("https://a.test/seo/x"), robotsCheck("https://a.test/ok")]);
    expect(x).toEqual({ allowed: false, reason: "robots.txt disallows /seo/x (Disallow: /seo/)", crawlDelayMs: 3000 });
    expect(y).toEqual({ allowed: true, crawlDelayMs: 3000 });
    await robotsCheck("https://a.test/again");
    expect(calls).toEqual(["https://a.test/robots.txt"]);
  });

  it("no robots.txt (4xx) or one served as HTML: everything allowed", async () => {
    served = { "https://b.test": text("nope", 404), "https://c.test": text("<!doctype html><p>home", 200, "text/html") };
    expect((await robotsCheck("https://b.test/x")).allowed).toBe(true);
    expect((await robotsCheck("https://c.test/x")).allowed).toBe(true);
  });

  it("5xx or unreachable after one retry: every page disallowed (RFC 9309), saying why", async () => {
    served = { "https://d.test": text("down", 503) };
    expect(await robotsCheck("https://d.test/x")).toEqual({ allowed: false, reason: "robots.txt unreachable (HTTP 503) — every page counts as disallowed" });
    expect(calls).toEqual(["https://d.test/robots.txt", "https://d.test/robots.txt"]);
    expect((await robotsCheck("https://gone.test/x")).reason).toBe("robots.txt unreachable (Failed to fetch) — every page counts as disallowed");
  });

  it("assertRobots throws with the way to opt out; respect false skips the check; the panel follows its setting", async () => {
    served = { "https://a.test": text("User-agent: *\nDisallow: /seo/\n") };
    await expect(assertRobots("https://a.test/seo/x", true)).rejects.toThrow("robots.txt disallows /seo/x (Disallow: /seo/) — pass respect_robots: false to take responsibility");
    await expect(assertRobots("https://a.test/seo/x", false)).resolves.toBeUndefined();
    expect(await respectsRobots(false)).toBe(false);
    expect(await respectsRobots(undefined)).toBe(true); // the setting's default
    stored.robots = false;
    expect(await respectsRobots(undefined)).toBe(false);
  });
});
