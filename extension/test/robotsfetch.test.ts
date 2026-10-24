// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertRobots, clearRobotsCache, respectsRobots, robotsCheck } from "../src/sw/robots";

const waits: number[] = [];
vi.mock("../src/core/pool", async (orig) => ({ ...(await orig<typeof import("../src/core/pool")>()), sleep: async (ms: number) => void waits.push(ms) }));

let served: Record<string, () => Response> = {};
let calls: string[] = [];
let stored: Record<string, unknown> = {};
beforeEach(() => {
  clearRobotsCache();
  calls = [];
  waits.length = 0;
  vi.useFakeTimers({ toFake: ["Date"] }); // robots.txt's cache ages by Date.now(); sleep is mocked above
  stored = {};
  vi.stubGlobal("fetch", async (u: string) => {
    calls.push(u);
    const f = served[new URL(u).origin];
    if (!f) throw new TypeError("Failed to fetch");
    return f();
  });
  vi.stubGlobal("chrome", { storage: { local: { get: async (k: string) => ({ [k]: stored[k] }) } } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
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

  it("5xx or unreachable after 3 tries (waits 1 s, then 3 s): every page disallowed (RFC 9309), saying what happened", async () => {
    served = { "https://d.test": text("down", 503) };
    expect(await robotsCheck("https://d.test/x")).toEqual({ allowed: false, reason: "robots.txt unreachable (HTTP 503 on 3 tries) — every page counts as disallowed; the page itself may be fine" });
    expect(calls).toEqual(Array(3).fill("https://d.test/robots.txt"));
    expect(waits).toEqual([1000, 3000]);
    expect((await robotsCheck("https://gone.test/x")).reason).toBe("robots.txt unreachable (Failed to fetch on 3 tries) — every page counts as disallowed; the page itself may be fine");
  });

  it("a robots.txt that times out says how long Hasat waited; one that answers on the third try is read", async () => {
    let n = 0;
    vi.stubGlobal("fetch", async (u: string) => {
      calls.push(u);
      if (new URL(u).origin === "https://slow.test") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      if (++n < 3) return new Response("down", { status: 500 });
      return new Response("User-agent: *\nDisallow: /seo/\n", { status: 200, headers: { "content-type": "text/plain" } });
    });
    expect((await robotsCheck("https://slow.test/x")).reason).toBe("robots.txt unreachable (timed out after 15 s on 3 tries) — every page counts as disallowed; the page itself may be fine");
    expect(await robotsCheck("https://flaky.test/ok")).toEqual({ allowed: true });
    expect((await robotsCheck("https://flaky.test/seo/x")).allowed).toBe(false); // the rules that came with the third try
  });

  it("an unreachable robots.txt is remembered for 60 s only; rules and a 404 keep the day", async () => {
    let up = false;
    served = { "https://r.test": () => (up ? new Response("User-agent: *\nDisallow: /no/\n", { status: 200 }) : new Response("down", { status: 500 })), "https://n.test": text("nope", 404) };
    const t0 = Date.now();
    expect((await robotsCheck("https://r.test/x")).allowed).toBe(false);
    expect(calls.length).toBe(3);
    vi.setSystemTime(t0 + 59_000);
    expect((await robotsCheck("https://r.test/x")).allowed).toBe(false);
    expect(calls.length).toBe(3); // still the cached answer
    up = true;
    vi.setSystemTime(t0 + 61_000);
    expect((await robotsCheck("https://r.test/x")).allowed).toBe(true); // the site recovered: asked again
    expect(calls.length).toBe(4);
    await robotsCheck("https://n.test/x");
    vi.setSystemTime(t0 + 2 * 3600_000);
    await robotsCheck("https://r.test/x");
    await robotsCheck("https://n.test/x");
    expect(calls.length).toBe(5); // rules and 404 are not asked again within the day
    vi.setSystemTime(t0 + 25 * 3600_000);
    await robotsCheck("https://r.test/x");
    expect(calls.length).toBe(6);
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

  it("an unreachable robots.txt's error says the page may be fine and ends with the way out", async () => {
    served = { "https://d.test": text("down", 500) };
    await expect(assertRobots("https://d.test/x", true)).rejects.toThrow(
      "robots.txt unreachable (HTTP 500 on 3 tries) — every page counts as disallowed; the page itself may be fine — pass respect_robots: false to take responsibility",
    );
  });
});
