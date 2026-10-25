// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROBOTS_WORST_MS } from "@hasat/shared";
import { assertRobots, clearRobotsCache, politeOptions, RETRY_WAITS, respectsRobots, ROBOTS_TRY_MS, robotsCheck } from "../src/sw/robots";

const waits: number[] = [];
let hang = false; // the pause between tries never ends: only an abort ends the wait
vi.mock("../src/core/pool", async (orig) => ({ ...(await orig<typeof import("../src/core/pool")>()), sleep: async (ms: number) => (waits.push(ms), hang ? new Promise<void>(() => {}) : undefined) }));

let served: Record<string, () => Response> = {};
let calls: string[] = [];
let stored: Record<string, unknown> = {};
beforeEach(() => {
  clearRobotsCache();
  calls = [];
  waits.length = 0;
  hang = false;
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
    expect(calls).not.toContain("https://d.test/x"); // the site answered: no probe of the page
  });

  describe("robots.txt that does not answer at all (network, timeout): the page is asked once, alongside the last try", () => {
    const DOWN = "www.gnu.test is unreachable from here (no answer to robots.txt nor to the page in 15 s — the site is down or blocks this network)";
    const inits: RequestInit[] = [];
    /** robots.txt fails as `robots`, the page as `page` (undefined: it answers 200). */
    const site = (robots: () => never, page?: () => never) =>
      vi.stubGlobal("fetch", async (u: string, init: RequestInit) => {
        calls.push(u);
        inits.push(init);
        if (u.endsWith("/robots.txt")) robots();
        if (page) page();
        return new Response("<p>home", { status: 200, headers: { "content-type": "text/html" } });
      });
    const timeout = (): never => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    };
    const refused = (): never => {
      throw new TypeError("Failed to fetch");
    };
    beforeEach(() => void (inits.length = 0));

    it("robots.txt and the page time out: the site is unreachable from here — not a robots.txt matter, no respect_robots way out", async () => {
      site(timeout, timeout);
      expect(await robotsCheck("https://www.gnu.test/philosophy/")).toEqual({ allowed: false, down: true, reason: DOWN });
      expect(calls).toEqual(["https://www.gnu.test/robots.txt", "https://www.gnu.test/robots.txt", "https://www.gnu.test/philosophy/", "https://www.gnu.test/robots.txt"]);
      const probe = inits[2];
      expect(probe).toMatchObject({ credentials: "omit", redirect: "manual" });
      expect(probe.signal).toBeInstanceOf(AbortSignal);
      await expect(assertRobots("https://www.gnu.test/other", true)).rejects.toThrow(new Error(DOWN));
      expect(calls).toHaveLength(4); // remembered like an unreachable robots.txt
    });

    it("robots.txt fails on the network but the page answers: the robots.txt wording, saying the page answers, with the way out", async () => {
      site(refused);
      expect(await robotsCheck("https://www.gnu.test/x")).toEqual({ allowed: false, reason: "robots.txt unreachable (Failed to fetch on 3 tries) — every page counts as disallowed; the page itself answers" });
      await expect(assertRobots("https://www.gnu.test/x", true)).rejects.toThrow("robots.txt unreachable (Failed to fetch on 3 tries) — every page counts as disallowed; the page itself answers — pass respect_robots: false to take responsibility");
      expect(calls.filter((c) => !c.endsWith("/robots.txt"))).toEqual(["https://www.gnu.test/x"]); // one probe
    });

    it("an HTTP 5xx on any try: the site answers, no probe", async () => {
      let n = 0;
      vi.stubGlobal("fetch", async (u: string) => {
        calls.push(u);
        if (++n === 1) return new Response("down", { status: 502 });
        return timeout();
      });
      expect((await robotsCheck("https://www.gnu.test/x")).reason).toBe("robots.txt unreachable (timed out after 15 s on 3 tries) — every page counts as disallowed; the page itself may be fine");
      expect(calls).toEqual(Array(3).fill("https://www.gnu.test/robots.txt"));
    });

    it("the probe ends with the run's abort, and an aborted probe set is not remembered", async () => {
      let probeSignal: AbortSignal | undefined;
      vi.stubGlobal("fetch", (u: string, init: RequestInit) => {
        calls.push(u);
        if (u.endsWith("/robots.txt")) return Promise.reject(new TypeError("Failed to fetch"));
        probeSignal = init.signal ?? undefined;
        return new Promise((_, no) => init.signal?.addEventListener("abort", () => no(init.signal?.reason)));
      });
      const ac = new AbortController();
      const p = robotsCheck("https://www.gnu.test/x", ac.signal);
      await vi.waitFor(() => expect(probeSignal).toBeDefined());
      ac.abort();
      await expect(p).rejects.toSatisfy((e: unknown) => /abort/i.test(`${(e as Error).name} ${(e as Error).message}`));
      await vi.waitFor(() => expect(probeSignal?.aborted).toBe(true));
      site(refused);
      expect((await robotsCheck("https://www.gnu.test/x")).reason).toContain("the page itself answers"); // asked again
    });
  });

  it("a robots.txt that times out says how long Hasat waited; one that answers on the third try is read", async () => {
    let n = 0;
    vi.stubGlobal("fetch", async (u: string) => {
      calls.push(u);
      if (new URL(u).origin === "https://slow.test") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      if (++n < 3) return new Response("down", { status: 500 });
      return new Response("User-agent: *\nDisallow: /seo/\n", { status: 200, headers: { "content-type": "text/plain" } });
    });
    expect((await robotsCheck("https://slow.test/x")).reason).toBe("slow.test is unreachable from here (no answer to robots.txt nor to the page in 15 s — the site is down or blocks this network)");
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

  it("after an unreachable entry expires, concurrent checks share ONE new probe set (not one each)", async () => {
    served = { "https://d.test": text("down", 500) };
    const t0 = Date.now();
    await robotsCheck("https://d.test/x");
    expect(calls).toHaveLength(3);
    vi.setSystemTime(t0 + 61_000);
    const got = await Promise.all(Array.from({ length: 5 }, (_, i) => robotsCheck(`https://d.test/${i}`)));
    expect(got.every((g) => !g.allowed)).toBe(true);
    expect(calls).toHaveLength(6); // three more tries, once
    served = { "https://d.test": text("User-agent: *\nDisallow: /no/\n") };
    vi.setSystemTime(t0 + 130_000);
    const rec = await Promise.all(Array.from({ length: 5 }, () => robotsCheck("https://d.test/ok")));
    expect(rec.every((g) => g.allowed)).toBe(true);
    expect(calls).toHaveLength(7); // one fetch for five checks
  });

  it("the worst case of one probe set fits the 50 s the daemon allows for it", () => {
    expect(3 * ROBOTS_TRY_MS + RETRY_WAITS.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(ROBOTS_WORST_MS);
  });

  describe("a run's abort signal ends a probe at once", () => {
    const isAbort = (e: unknown) => /abort/i.test(`${(e as Error).name} ${(e as Error).message}`);
    it("during the pause between tries", async () => {
      served = { "https://d.test": text("down", 500) };
      hang = true;
      const ac = new AbortController();
      const p = robotsCheck("https://d.test/x", ac.signal);
      await vi.waitFor(() => expect(waits).toEqual([1000]));
      ac.abort();
      await expect(p).rejects.toSatisfy(isAbort);
      expect(calls).toHaveLength(1); // no second try
    });

    it("during a fetch that does not answer: the fetch itself is aborted", async () => {
      let fetchSignal: AbortSignal | undefined;
      vi.stubGlobal("fetch", (_u: string, init: RequestInit) => {
        fetchSignal = init.signal ?? undefined;
        return new Promise((_, no) => init.signal?.addEventListener("abort", () => no(init.signal?.reason)));
      });
      const ac = new AbortController();
      const p = robotsCheck("https://slow.test/x", ac.signal);
      await vi.waitFor(() => expect(fetchSignal).toBeDefined());
      ac.abort();
      await expect(p).rejects.toSatisfy(isAbort);
      await vi.waitFor(() => expect(fetchSignal?.aborted).toBe(true));
    });

    it("an aborted probe is not cached as an answer: the next check asks again", async () => {
      served = { "https://d.test": text("down", 500) };
      hang = true;
      const ac = new AbortController();
      const p = robotsCheck("https://d.test/x", ac.signal);
      await vi.waitFor(() => expect(waits).toHaveLength(1));
      ac.abort();
      await p.catch(() => {});
      hang = false;
      served = { "https://d.test": text("User-agent: *\nDisallow: /no/\n") };
      expect(await robotsCheck("https://d.test/ok")).toEqual({ allowed: true });
    });

    it("one run's abort does not stop the probe another run waits for", async () => {
      let n = 0;
      vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
        calls.push(_u);
        await new Promise((r) => setTimeout(r, 20));
        if (init.signal?.aborted) throw init.signal.reason;
        return new Response(`User-agent: *\nDisallow: /n${++n}/\n`, { status: 200 });
      });
      vi.useRealTimers();
      const a = new AbortController();
      const b = new AbortController();
      const pa = robotsCheck("https://shared.test/x", a.signal);
      const pb = robotsCheck("https://shared.test/y", b.signal);
      a.abort();
      await expect(pa).rejects.toBeDefined();
      expect(await pb).toEqual({ allowed: true });
      expect(calls).toHaveLength(1);
    });

    it("a check that starts right after the last waiter aborted does not join the dying probe", async () => {
      let n = 0;
      vi.stubGlobal("fetch", (u: string, init: RequestInit) => {
        calls.push(u);
        if (++n === 1) return new Promise((_, no) => init.signal?.addEventListener("abort", () => no(init.signal?.reason))); // the first probe hangs until aborted
        return Promise.resolve(new Response("User-agent: *\nDisallow: /no/\n", { status: 200 }));
      });
      const ac = new AbortController();
      const p1 = robotsCheck("https://race.test/x", ac.signal);
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      ac.abort();
      // one microtask after the abort: the last waiter has left (its finally ran) but the dying probe's own rejection is still travelling its chain
      let p2!: ReturnType<typeof robotsCheck>;
      queueMicrotask(() => void (p2 = robotsCheck("https://race.test/y")));
      await p1.catch(() => {});
      expect(await p2).toEqual({ allowed: true });
      expect(calls).toHaveLength(2); // a new probe, not the aborted one
      await Promise.resolve();
      expect(await robotsCheck("https://race.test/no/z")).toMatchObject({ allowed: false }); // and it is the one cached
      expect(calls).toHaveLength(2);
    });

    it("assertRobots and politeOptions take the signal; politeOptions does not swallow an abort", async () => {
      served = { "https://d.test": text("down", 500) };
      hang = true;
      const ac = new AbortController();
      const p1 = assertRobots("https://d.test/x", true, ac.signal);
      const p2 = politeOptions({ delayMs: 1000 }, "https://d.test/y", true, ac.signal);
      await vi.waitFor(() => expect(waits.length).toBeGreaterThan(0));
      ac.abort();
      await expect(p1).rejects.toBeDefined();
      await expect(p2).rejects.toBeDefined();
      // not respecting robots.txt: no probe, no signal needed
      await expect(assertRobots("https://d.test/x", false, ac.signal)).resolves.toBeUndefined();
      hang = false;
      expect(await politeOptions({ delayMs: 1000 }, "https://d.test/y", false, ac.signal)).toEqual({ delayMs: 1000 });
    });
  });
});
