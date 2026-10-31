import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, rowReason, type Candidate, type DetailsStep, type RemoteJob, type Row, type ToDaemon } from "@hasat/shared";
import type { Emit } from "../src/jobs";

const runList = vi.fn(async (..._a: unknown[]): Promise<string | void> => {});
vi.mock("../src/sw/list", () => ({ runList: (...a: unknown[]) => runList(...a) }));
const runDetails = vi.fn(async (..._a: unknown[]) => {});
vi.mock("../src/sw/details", () => ({ runDetails: (...a: unknown[]) => runDetails(...a) }));
import { detectRemote, runRemote } from "../src/sw/remote";

// robots.txt is its own test (robotsfetch.test.ts): here every page is allowed, without a network fetch, but the ones in disallowed
const disallowed = new Set<string>();
vi.mock("../src/sw/robots", () => ({
  assertRobots: async (url: string, respect: boolean) => {
    const path = new URL(url).pathname;
    if (respect && disallowed.has(url)) throw new Error(`robots.txt disallows ${path} (Disallow: ${path}) — pass respect_robots: false to take responsibility`);
  },
  robotsCheck: async () => ({ allowed: true }),
  respectsRobots: async (j?: boolean) => j ?? true,
  // a host's Crawl-delay raises the run's delay (crawlDelay: host → ms)
  politeOptions: async (o: { delayMs: number }, url?: string) => (url && crawlDelay[new URL(url).host] ? { ...o, delayMs: crawlDelay[new URL(url).host] } : o),
}));
const crawlDelay: Record<string, number> = {};

const lists = [
  { list: { container: { candidates: [{ type: "css", value: "#a" }] }, item: "div.a", fields: [] }, count: 3, sample: [], rare: [], rareMore: 0 },
  { list: { container: { candidates: [{ type: "xpath", value: "/x" }, { type: "css", value: "#b" }] }, item: "li.b", fields: [] }, count: 4, sample: [], rare: [{ name: "span_2", css: "span.badge", items: 1 }], rareMore: 7 },
];
const session: Record<string, unknown> = {};
const sent: { cmd: string; container?: string; item?: string }[] = [];
let resolved: unknown = null; // the content script's answer to resolveList
let shown: { lists: unknown[]; match?: unknown } = { lists }; // what detectLists finds (match: where the job's item points)
let facts: { httpStatus?: number; title?: string; contentType?: string; sniffed?: "XML"; challenge?: "waf_challenge" } = { httpStatus: 200, title: "Shop" }; // what the page was
let looks: unknown[] = []; // what the bot-check looks (unblock, detection only) answer, in turn; then: none, or a challenge forever when stuck
let stuck: unknown = null; // the challenge every look sees once looks ran out (null: none)
const waf = { captcha: { category: "waf_challenge" } };
let settings: Record<string, unknown> = {}; // the extension's settings (chrome.storage.local): the unblocker policy of a detect
/** What a page of a run over several URLs answers instead (the tab opened last is that URL's): its lists, its facts, a captcha that stays, a sign-in wall. */
let byUrl: Record<string, { shown?: typeof shown; facts?: typeof facts; stuck?: unknown; wall?: boolean; kinds?: Record<string, string[]> }> = {};
let opened = ""; // the URL of the tab the last command ran in
const tabUrls = new Map<number, string>();
let nextTab = 1;
let stall: Record<string, number> = {}; // how many more tabs of a URL never finish loading
let loading = false; // the tab opened last never finishes loading
const answer = (cmd: string) => {
  const p = byUrl[opened] ?? {};
  if (cmd === "signInWall") return { wall: !!p.wall };
  if (cmd === "listKinds") return { kinds: p.kinds ?? {} };
  return cmd === "detectLists" ? (p.shown ?? shown) : cmd === "resolveList" ? { list: resolved } : cmd === "pageInfo" ? (p.facts ?? facts) : cmd === "unblock" ? (looks.shift() ?? p.stuck ?? stuck ?? {}) : { next: null };
};
let hung = ""; // a content-script command that never answers
const tabs = {
  create: vi.fn(async (o: { url: string }) => {
    opened = o.url;
    loading = (stall[o.url] ?? 0) > 0;
    if (loading) stall[o.url]--;
    const id = nextTab++;
    tabUrls.set(id, o.url);
    return { id };
  }),
  get: async (id?: number) => ({ status: loading ? "loading" : "complete", url: (id !== undefined && tabUrls.get(id)) || "x" }), remove: vi.fn(async () => {}), sendMessage: async (t: number, m: { cmd: string }) => (tabUrls.has(t) ? (opened = tabUrls.get(t)!) : undefined, sent.push(m), m.cmd === hung ? new Promise(() => {}) : answer(m.cmd)) };
vi.stubGlobal("chrome", {
  tabs,
  scripting: { executeScript: async () => [] },
  storage: { session: { set: async (o: object) => void Object.assign(session, o), remove: async (k: string) => void delete session[k] }, local: { get: async (k: string) => ({ [k]: settings[k] }) } },
});

const job = (extra: object = {}): RemoteJob => ({ mode: "list", url: "https://a.test", candidate: 0, pagination: { method: "auto" }, options: DEFAULT_OPTIONS, ...extra });
const run = (j: RemoteJob, signal = new AbortController().signal) => runRemote("r", j, () => {}, signal);

describe("runRemote / detectRemote", () => {
  beforeEach(() => {
    runList.mockClear();
    runDetails.mockClear();
    tabs.create.mockClear();
    sent.length = 0;
    shown = { lists };
    facts = { httpStatus: 200, title: "Shop" };
    hung = "";
    looks = [];
    stuck = null;
    settings = {};
    byUrl = {};
    stall = {};
    loading = false;
    tabUrls.clear();
    nextTab = 1;
    disallowed.clear();
    for (const h of Object.keys(crawlDelay)) delete crawlDelay[h];
  });

  it("candidates carry the item signature and the container css", async () => {
    expect(((await detectRemote("https://a.test")) as Candidate[])[1]).toMatchObject({ index: 1, item: "li.b", container: "#b", count: 4 });
  });

  it("candidates carry the leaves the fields left out as fields_rare, and only when there are some", async () => {
    const [a, b] = (await detectRemote("https://a.test")) as Candidate[];
    expect(b.fields_rare).toEqual([{ name: "span_2", css: "span.badge", items: 1 }]);
    expect(b.fields_rare_more).toBe(7); // the leaves the extension found beyond the ones it names
    expect("fields_rare" in a).toBe(false);
    expect("fields_rare_more" in a).toBe(false);
  });

  describe("detect answers within what the daemon waits for it: its own steps are bounded", () => {
    afterEach(() => vi.useRealTimers());
    const settle = (p: Promise<unknown>) => p.then((v) => ({ v }), (e: Error) => ({ e: e.message }));

    it("finding the lists gives up after 30 s", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      hung = "detectLists";
      const r = settle(detectRemote("https://a.test"));
      await vi.advanceTimersByTimeAsync(29_000);
      let done = false;
      void r.then(() => (done = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(2000);
      expect(await r).toEqual({ e: 'page did not answer "detectLists" in 30 s' });
    });

    it("reading the page's status waits at most 5 s, then answers the candidates as they are", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      hung = "pageInfo";
      const r = settle(detectRemote("https://a.test"));
      await vi.advanceTimersByTimeAsync(6000);
      const got = (await r) as { v: Candidate[] };
      expect(got.v).toHaveLength(2);
    });
  });

  it("a captcha still guarding the page after the look (the extension's policy) or a sign-in wall on a page without lists: the answer carries it (the daemon's reason is captcha / login_required, not empty)", async () => {
    for (const category of ["recaptcha_v2", "hcaptcha", "datadome", "custom_captcha"]) {
      looks = [{ captcha: { category } }];
      sent.length = 0;
      expect(await detectRemote("https://a.test"), category).toEqual({ candidates: [], page: { status: 200, title: "Shop", captcha: category } });
      expect(sent.map((m) => m.cmd), category).not.toContain("detectLists"); // the captcha page's lists are not the content
    }
    shown = { lists: [] };
    byUrl["https://a.test"] = { wall: true };
    expect(await detectRemote("https://a.test")).toEqual({ candidates: [], page: { status: 200, title: "Shop", wall: true } });
    shown = { lists }; // lists on a page with a wall: the lists, as before (the wall is asked only when there is none)
    sent.length = 0;
    expect(Array.isArray(await detectRemote("https://a.test"))).toBe(true);
    expect(sent.map((m) => m.cmd)).not.toContain("signInWall");
  });

  it("no list on a page that answered an error: the answer carries the page's status and title; on a healthy page it stays an empty array", async () => {
    shown = { lists: [] };
    facts = { httpStatus: 403, title: "Access Denied" };
    expect(await detectRemote("https://a.test")).toEqual({ candidates: [], page: { status: 403, title: "Access Denied" } });
    facts = { httpStatus: 200, title: "Just a moment..." }; // a block page's title with no status to doubt it
    expect(await detectRemote("https://a.test")).toEqual({ candidates: [], page: { status: 200, title: "Just a moment..." } });
    facts = { httpStatus: 200, title: "Shop" };
    expect(await detectRemote("https://a.test")).toEqual([]);
    facts = { title: "Shop" }; // a page served from cache has no status
    expect(await detectRemote("https://a.test")).toEqual([]);
  });

  it("candidates found on a page that answered an error (a nav menu on a 403 page) still come with its status and title; healthy pages stay a plain array", async () => {
    shown = { lists };
    facts = { httpStatus: 403, title: "Access Denied", contentType: "text/html" };
    const blocked = (await detectRemote("https://a.test")) as { candidates: Candidate[]; page: unknown };
    expect(blocked.candidates).toHaveLength(2);
    expect(blocked.page).toEqual({ status: 403, title: "Access Denied", contentType: "text/html" });
    facts = { httpStatus: 404, title: "Not found" };
    expect(await detectRemote("https://a.test")).toMatchObject({ page: { status: 404 } });
    facts = { httpStatus: 200, title: "Just a moment..." }; // a 200 page with candidates and a challenge title: the candidates, as before
    expect(Array.isArray(await detectRemote("https://a.test"))).toBe(true);
    facts = { httpStatus: 200, title: "Shop", contentType: "text/html" };
    expect(Array.isArray(await detectRemote("https://a.test"))).toBe(true);
    facts = {};
    expect(Array.isArray(await detectRemote("https://a.test"))).toBe(true);
  });

  describe("a JSON, CSV or XML document is no list page: detect answers its note and no candidates, whatever the DOM looks like", () => {
    const note = { candidates: [] as Candidate[] };
    it("candidates are discarded — the lines of Chrome's XML viewer (div.line x334) are not data — and the lists are not even looked for", async () => {
      shown = { lists }; // what detectLists finds in the viewer's DOM
      for (const contentType of ["text/xml", "application/xml", "application/rss+xml", "application/atom+xml", "application/rss+xml; charset=utf-8", "application/json", "text/csv"]) {
        sent.length = 0;
        facts = { httpStatus: 200, title: "", contentType };
        expect(await detectRemote("https://a.test"), contentType).toEqual({ ...note, page: { status: 200, title: "", contentType } });
        expect(sent.map((m) => m.cmd), contentType).not.toContain("detectLists");
      }
    });

    it("an RSS feed the browser shows as plain text (news.ycombinator.com/rss): sniffed XML, no candidates, no junk", async () => {
      shown = { lists: [] };
      facts = { httpStatus: 200, title: "", contentType: "text/plain", sniffed: "XML" } as typeof facts;
      expect(await detectRemote("https://a.test")).toEqual({ ...note, page: { status: 200, title: "", contentType: "text/plain", sniffed: "XML" } });
    });

    it("healthy pages stay byte-identical: html and plain text, with and without lists, an unknown status; the page's status is asked first", async () => {
      for (const f of [{ httpStatus: 200, title: "Shop", contentType: "text/html" }, { httpStatus: 200, title: "Notes", contentType: "text/plain" }, { title: "Shop" }, {}] as (typeof facts)[]) {
        facts = f;
        sent.length = 0;
        shown = { lists };
        const withLists = await detectRemote("https://a.test");
        expect(Array.isArray(withLists)).toBe(true);
        expect((withLists as Candidate[]).map((c) => c.item)).toEqual(["div.a", "li.b"]);
        expect(sent.slice(0, 2).map((m) => m.cmd)).toEqual(["unblock", "pageInfo"]); // the bot-check look (none here), then the page's status
        shown = { lists: [] };
        expect(await detectRemote("https://a.test")).toEqual([]);
      }
    });
  });

  it("list mode on a JSON, CSV or XML document points at scrape mode json — also when the viewer's DOM has lists, which are not data", async () => {
    for (const lists_ of [[], lists]) {
      shown = { lists: lists_ };
      for (const [contentType, kind] of [["application/json", "JSON"], ["text/csv", "CSV"], ["application/rss+xml", "XML"], ["text/xml", "XML"], ["application/xml", "XML"]]) {
        facts = { httpStatus: 200, contentType };
        await expect(run(job({ item: "li.x" })), contentType).rejects.toThrow(`this URL returns ${kind} (${contentType}) — use scrape mode json`);
      }
      facts = { httpStatus: 200, contentType: "text/plain", sniffed: "XML" } as typeof facts;
      await expect(run(job({ item: "li.x" }))).rejects.toThrow("this URL returns XML (the browser shows it as text/plain) — use scrape mode json");
    }
    expect(runList).not.toHaveBeenCalled();
    shown = { lists: [] };
    facts = { httpStatus: 200, contentType: "text/html" };
    await expect(run(job({ item: "li.x" }))).rejects.toThrow("list li.x not found on page; call detect_lists again");
    shown = { lists };
    await run(job({ item: "li.b" })); // a healthy page with lists: as always
    expect(runList).toHaveBeenCalledTimes(1);
  });

  describe("an AWS WAF challenge (Dribbble's first visit): it reloads into the page by itself, so the page is waited for", () => {
    afterEach(() => vi.useRealTimers());
    const settle = (p: Promise<unknown>) => p.then((v) => ({ v }), (e: Error) => ({ e: e.message }));

    it("detect_lists: the lists of the page it reloads into, not the challenge's none", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      looks = [waf, waf, waf]; // the challenge for about 3 s, then the page
      const r = settle(detectRemote("https://a.test"));
      await vi.advanceTimersByTimeAsync(5000);
      expect(((await r) as { v: Candidate[] }).v.map((c) => c.item)).toEqual(["div.a", "li.b"]);
      const cmds = sent.map((m) => m.cmd);
      expect(cmds.filter((c) => c === "unblock")).toHaveLength(4); // three looks at the challenge, the fourth at the page
      expect(cmds.lastIndexOf("unblock")).toBeLessThan(cmds.indexOf("detectLists")); // the lists are looked for once it passed
    });

    it("one that never passes: detect_lists answers no list and the page's facts (the daemon's hint), after at most 15 s, without looking for lists", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      stuck = waf;
      facts = { httpStatus: 202, title: "", challenge: "waf_challenge" };
      const r = settle(detectRemote("https://a.test"));
      let done = false;
      void r.then(() => (done = true));
      await vi.advanceTimersByTimeAsync(16_500);
      expect(done).toBe(true);
      expect(await r).toEqual({ v: { candidates: [], page: { status: 202, title: "", challenge: "waf_challenge" } } });
      expect(sent.map((m) => m.cmd)).not.toContain("detectLists");
      const looked = sent.filter((m) => m.cmd === "unblock").length;
      expect(looked).toBeGreaterThanOrEqual(14);
      expect(looked).toBeLessThanOrEqual(17); // about one look a second for 15 s
    });

    it("list mode on one that never passes fails saying so: blocked:waf_challenge, how long, and what to try", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      stuck = waf;
      facts = { httpStatus: 202, title: "", challenge: "waf_challenge" };
      const r = settle(run(job({ item: "li.b" })));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await r).toEqual({ e: `blocked:waf_challenge — the site's bot check (AWS WAF) did not let the browser through in 15 s; try browser: "chrome" (your own Chrome, which may already have passed it) or try again later` });
      expect(runList).not.toHaveBeenCalled();
    });

    it("the wait is part of the page load: a short timeout_seconds shortens it, and the error says how long it really waited", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      stuck = waf;
      facts = { httpStatus: 202, title: "", challenge: "waf_challenge" };
      const r = settle(detectRemote("https://a.test", true, 5000));
      await vi.advanceTimersByTimeAsync(7000);
      expect(await r).toMatchObject({ v: { candidates: [] } });
      expect(sent.filter((m) => m.cmd === "unblock").length).toBeLessThanOrEqual(7);
      const l = settle(run(job({ item: "li.b", options: { ...DEFAULT_OPTIONS, timeoutMs: 5000 } })));
      await vi.advanceTimersByTimeAsync(7000);
      expect(await l).toMatchObject({ e: expect.stringContaining("did not let the browser through in 5 s;") });
    });

    it("the policy is followed: error answers at once, warn goes on (a list run reads the page as it is)", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      stuck = waf;
      facts = { httpStatus: 202, title: "", challenge: "waf_challenge" };
      settings = { unblocker: { waf_challenge: "error" } }; // detect_lists follows the extension's settings
      const d = settle(detectRemote("https://a.test"));
      await vi.advanceTimersByTimeAsync(100);
      expect(await d).toEqual({ v: { candidates: [], page: { status: 202, title: "", challenge: "waf_challenge" } } });
      expect(sent.filter((m) => m.cmd === "unblock")).toHaveLength(1);
      settings = {};
      const e = settle(run(job({ item: "li.b", unblocker: { waf_challenge: "error" } })));
      await vi.advanceTimersByTimeAsync(100);
      expect(await e).toEqual({ e: "blocked:waf_challenge" });
      const w = settle(run(job({ item: "li.b", unblocker: { waf_challenge: "warn" } })));
      await vi.advanceTimersByTimeAsync(100);
      expect(await w).toMatchObject({ v: { grown: [] } });
      expect(runList).toHaveBeenCalledTimes(1);
    });

    it("a stopped run stops the wait", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      stuck = waf;
      const ac = new AbortController();
      const r = settle(run(job({ item: "li.b" }), ac.signal));
      let done = false;
      void r.then(() => (done = true));
      await vi.advanceTimersByTimeAsync(2000);
      ac.abort();
      await vi.advanceTimersByTimeAsync(1000);
      expect(done).toBe(true);
      expect(runList).not.toHaveBeenCalled();
    });

    it("a Cloudflare challenge that never passes on a list's start page: blocked:cloudflare_turnstile, not no list", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      stuck = { captcha: { category: "cloudflare_turnstile" } };
      facts = { httpStatus: 403, title: "Just a moment..." };
      shown = { lists: [] };
      const r = settle(run(job({ item: "li.b" })));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await r).toEqual({ e: "blocked:cloudflare_turnstile" });
    });
  });

  describe("item: a css that selects a candidate's items is that candidate (li.shot-thumbnail for li.js-thumbnail.shot-thumbnail.shot-thumbnail-container)", () => {
    it("the page is asked where the item points; the candidate whose items it selects exactly is run", async () => {
      shown = { lists, match: { index: 1, exact: true } };
      await run(job({ item: "li.x" }));
      expect(sent.find((m) => m.cmd === "detectLists")?.item).toBe("li.x");
      expect(runList.mock.calls[0][0]).toMatchObject({ list: { item: "li.b" } });
    });

    it("a css that selects other elements: the error names the closest candidate's item and its count", async () => {
      shown = { lists, match: { index: 1 } };
      await expect(run(job({ item: "li.x" }))).rejects.toThrow("list li.x not found on page; did you mean li.b (4 items)?");
    });

    it("a candidate's container passed as item: the error says so and gives its item", async () => {
      shown = { lists, match: { index: 0, container: true } };
      await expect(run(job({ item: "#a" }))).rejects.toThrow("list #a not found on page: that is the container of candidate 0; its item is div.a (3 items)");
    });

    it("a css the page cannot read: says so", async () => {
      shown = { lists, match: { invalid: true } };
      await expect(run(job({ item: "li[" }))).rejects.toThrow("list li[ not found on page: li[ is not a valid css selector");
    });
  });

  it("a list run that stopped at a sign-in wall says so with its end (stopReason login_required)", async () => {
    runList.mockImplementationOnce(async () => "login_required");
    expect(await run(job({ item: "li.b" }))).toEqual({ grown: [], stopReason: "login_required" });
  });

  it("picks the list by item, falls back to the index without one, and errors when the item is gone", async () => {
    await run(job({ candidate: 0, item: "li.b" }));
    expect(runList.mock.calls[0][0]).toMatchObject({ list: { item: "li.b" } });
    expect(sent.find((m) => m.cmd === "findNext")?.container).toBe("#b"); // pagination is searched after the chosen list
    await run(job({ candidate: 0 }));
    expect(runList.mock.calls[1][0]).toMatchObject({ list: { item: "div.a" } });
    await expect(run(job({ item: "ul.x" }))).rejects.toThrow("list ul.x not found on page; call detect_lists again");
  });

  it("a list run ends with the leaves of later pages that never became columns (job.list.rareLater, left there by runList); none, nothing", async () => {
    const later = [{ name: "badge", css: "span.sale", items: 3 }];
    runList.mockImplementationOnce(async (...a: unknown[]) => {
      const j = a[0] as { list: object };
      j.list = { ...j.list, rareLater: later }; // what runList does at the end of a run
    });
    expect(await run(job({ item: "li.b" }))).toEqual({ grown: [], rareLater: later });
    expect(await run(job({ item: "li.b" }))).toEqual({ grown: [] }); // a list run always says what it grew, none too: the daemon then knows
  });

  it("a list run that fails part way (page 3 does not load) carries the same on its error: a partial run keeps them", async () => {
    const field = (name: string) => ({ name, selector: { candidates: [{ type: "css", value: `.${name}` }] }, attr: "text" });
    const later = [{ name: "note", css: "span.note", items: 3, of: 50 }];
    runList.mockImplementationOnce(async (...a: unknown[]) => {
      const j = a[0] as { list: Record<string, unknown> & { fields: unknown[] } };
      j.list = { ...j.list, fields: [...j.list.fields, field("badge")], grown: 1, rareLater: later };
      throw new Error("page load timeout after 30 s");
    });
    const e = await run(job({ item: "li.b" })).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).toBe("page load timeout after 30 s");
    expect((e as { runEnd?: unknown }).runEnd).toEqual({ grown: ["badge"], rareLater: later });
  });

  it("…and the names of the columns it grew on later pages (the last job.list.grown fields), so the daemon compares only the columns it started with", async () => {
    const field = (name: string) => ({ name, selector: { candidates: [{ type: "css", value: `.${name}` }] }, attr: "text" });
    runList.mockImplementationOnce(async (...a: unknown[]) => {
      const j = a[0] as { list: Record<string, unknown> & { fields: unknown[] } };
      j.list = { ...j.list, fields: [...j.list.fields, field("tag_6"), field("sale")], grown: 2 };
    });
    expect(await run(job({ item: "li.b" }))).toEqual({ grown: ["tag_6", "sale"] });
  });

  it("refuses non-http(s) URLs before opening a tab", async () => {
    await expect(detectRemote("file:///etc/passwd")).rejects.toThrow(/http/);
    await expect(run({ mode: "details", urls: ["https://a.test", "chrome://settings"], actions: [], options: DEFAULT_OPTIONS })).rejects.toThrow(/http/);
    expect(tabs.create).not.toHaveBeenCalled();
  });

  it("does nothing when cancelled before it starts", async () => {
    const ac = new AbortController();
    ac.abort();
    await run(job(), ac.signal);
    expect(tabs.create).not.toHaveBeenCalled();
    expect(runList).not.toHaveBeenCalled();
  });

  it("tracks its tab in session storage while open", async () => {
    await detectRemote("https://a.test");
    expect(tabs.remove).toHaveBeenCalledWith(7);
    expect(session).toEqual({});
  });

  it("runs a recipe list as is: no detection, its picked next button and delays", async () => {
    resolved = { container: { candidates: [{ type: "css", value: "#r" }] }, item: "li.r", fields: [] };
    const next = { candidates: [{ type: "xpath" as const, value: "//a[.='›']" }], byteSize: 40 };
    await run(job({ list: { container: { candidates: [{ type: "css", value: "#r" }] }, fields: "auto" }, pagination: { method: "navigate", next, delays: { pageLoadMs: 5 } } }));
    expect(sent.map((m) => m.cmd)).toEqual(["unblock", "pageInfo", "resolveList"]); // no bot check to wait for, what the document is, then its list: nothing detected
    expect(runList.mock.calls[0][0]).toMatchObject({ list: { item: "li.r" }, pagination: { method: "navigate", next, delays: { pageLoadMs: 5 } } });
  });

  describe("fieldsAdd and fields", () => {
    const title = { name: "title", selector: null, attr: "text", type: "text" };
    const found = lists[0].list as { fields: unknown[]; auto?: boolean };
    const given = (extra: object) => run(job({ candidate: 0, ...extra })).then(() => runList.mock.calls.at(-1)![0] as { list: { fields: { name: string; attr: string; selector: unknown }[]; auto?: boolean } });
    beforeEach(() => {
      found.fields = [title];
      found.auto = true;
    });

    it("fieldsAdd are appended to the detected columns under the names the agent gave (one named like a detected column takes its place), and the list no longer grows (not auto)", async () => {
      const { list } = await given({ fieldsAdd: [{ name: "title", css: "span.badge" }, { name: "price", css: ":scope", attr: "data-price" }] });
      expect(list.fields.map((f) => f.name)).toEqual(["title", "price"]); // the daemon's cleaning keeps the agent's columns by its names
      expect(list.fields[0]).toMatchObject({ attr: "text", selector: { candidates: [{ type: "css", value: "span.badge" }] } });
      expect(list.fields[1]).toMatchObject({ attr: "data-price", selector: null }); // :scope is the item itself
      expect(list.auto).toBeUndefined(); // the agent named columns of its own: the list does not add any behind its back
    });

    it("a detected series keeps its numbers when a fieldsAdd takes the place of one member; two fieldsAdd of one name are numbered past every column", async () => {
      found.fields = [title, { ...title, name: "title_2" }];
      expect((await given({ fieldsAdd: [{ name: "title", css: "span.badge" }] })).list.fields.map((f) => f.name)).toEqual(["title_2", "title"]);
      expect((await given({ fieldsAdd: [{ name: "x", css: "b" }, { name: "x", css: "i" }, { name: "title_2", css: "em" }] })).list.fields.map((f) => f.name)).toEqual(["title", "x", "x_2", "title_2"]);
    });

    it("fields replace every detected column and end the auto: those columns are the agent's, they do not grow", async () => {
      const { list } = await given({ fields: [{ name: "h", css: "h3" }] });
      expect(list.fields.map((f) => f.name)).toEqual(["h"]);
      expect(list.auto).toBeUndefined();
    });

    it("both: fields first, then fieldsAdd after them (not auto)", async () => {
      const { list } = await given({ fields: [{ name: "h", css: "h3" }], fieldsAdd: [{ name: "h", css: "i" }] });
      expect(list.fields.map((f) => f.name)).toEqual(["h", "h_2"]);
      expect(list.auto).toBeUndefined();
    });

    it("without either the detected list is run as it is", async () => {
      const { list } = await given({});
      expect(list.fields).toEqual([title]);
      expect(list.auto).toBe(true);
    });
  });

  it("fails clearly when a recipe's list is gone", async () => {
    resolved = null;
    await expect(run(job({ list: { container: { candidates: [{ type: "css", value: "#gone" }] }, fields: "auto" } }))).rejects.toThrow(/recipe's list was not found/);
  });

  it("puts a recipe's detail steps before fields and actions", async () => {
    const step: DetailsStep = { kind: "elements", fields: [{ name: "t", selector: null, attr: "text", type: "text" }] };
    await run({ mode: "details", urls: ["https://a.test/1"], steps: [step], fields: [{ name: "h", css: "h1" }], actions: ["json_ld"], options: DEFAULT_OPTIONS });
    expect(runDetails.mock.calls[0][0]).toMatchObject({ steps: [step, { kind: "elements", fields: [{ name: "h" }] }, { kind: "action", action: "json_ld" }] });
  });

  describe("a list over several URLs (urls): one run, the first found list's columns on every page, a row of its own for a page that gave none", () => {
    const urls = ["https://a.test/1", "https://a.test/2", "https://a.test/3", "https://a.test/4"];
    const field = (name: string) => ({ name, selector: { candidates: [{ type: "css", value: `.${name}` }] }, attr: "text" });
    const out: ToDaemon[] = [];
    const many = (extra: object = {}, signal = new AbortController().signal) =>
      runRemote("r", job({ url: urls[0], urls, item: "li.b", options: { ...DEFAULT_OPTIONS, delayMs: 0 }, ...extra }), (m) => out.push(m), signal);
    /** Every row sent, at its index: the indices must run on across the URLs. */
    const rows = (): (Row & { i: number })[] => out.flatMap((m) => (m.type === "rows" ? m.rows.map((r, k) => ({ ...r, i: m.startIdx + k })) : []));
    const listJob = (n: number) => runList.mock.calls[n][0] as { url: string; later?: boolean; options: { maxItems?: number }; list: { item: string; fields: { name: string }[]; grown?: number } };
    /** The first URL's list reads two pages and grows a column on the second; any other reads one row. */
    const pages = async (...a: unknown[]) => {
      const [j, e] = a as [{ url: string; list: Record<string, unknown> & { fields: unknown[] } }, Emit];
      if (j.url !== urls[0]) return void (await e.rows([{ t: `on ${j.url}` }], 0));
      await e.rows([{ t: "a" }, { t: "b" }], 0);
      j.list = { ...j.list, fields: [...j.list.fields, field("badge")], grown: 1 };
      await e.rows([{ t: "c", badge: "new" }], 2);
    };
    beforeEach(() => {
      out.length = 0;
      runList.mockImplementation(pages);
    });
    afterEach(() => runList.mockImplementation(async () => {}));

    it("rows carry _source_url and _fetched_at, indices run on; a page without the list is one empty row, a disallowed one one robots_disallowed row; the run goes on", async () => {
      byUrl[urls[1]] = { shown: { lists: [lists[0]] } }; // no li.b on this page
      disallowed.add(urls[2]);
      expect(await many({ options: { ...DEFAULT_OPTIONS, delayMs: 0, maxItems: 10 } })).toEqual({ grown: ["badge"] });
      const got = rows();
      expect(got.map((r) => r.i)).toEqual([0, 1, 2, 3, 4, 5]);
      expect(got.map(({ i: _, _fetched_at, ...r }) => (expect(_fetched_at).toEqual(expect.any(String)), r))).toEqual([
        { _source_url: urls[0], t: "a" },
        { _source_url: urls[0], t: "b" },
        { _source_url: urls[0], t: "c", badge: "new" },
        { _source_url: urls[1], _error: "list li.b not found on page; call detect_lists again", _status: "empty", _http_status: 200 },
        { _source_url: urls[2], _error: "robots.txt disallows /3 (Disallow: /3) — pass respect_robots: false to take responsibility", _status: "robots_disallowed" },
        { _source_url: urls[3], t: `on ${urls[3]}` },
      ]);
      expect(tabs.create.mock.calls.map(([o]) => o.url)).toEqual([urls[0], urls[1], urls[3]]); // the disallowed page is never opened
      expect(got.map((r) => rowReason(r)?._reason)).toEqual([undefined, undefined, undefined, "empty", "robots_disallowed", undefined]); // the daemon stamps _reason / _next by these
      // the fourth page is read with the run's columns (the one grown on the first page's second page too), as a later page, with what max_items leaves
      expect(listJob(1)).toMatchObject({ url: urls[3], later: true, options: { maxItems: 7 }, list: { item: "li.b", fields: [{ name: "badge" }], grown: 1 } });
      expect(listJob(0).later).toBeFalsy();
    });

    it("a page that fails after some rows adds a partial row; one that stopped at a sign-in wall too, and the run says login_required", async () => {
      runList.mockImplementation(async (...a: unknown[]) => {
        const [j, e] = a as [{ url: string }, Emit];
        await e.rows([{ t: j.url }], 0);
        if (j.url === urls[0]) throw new Error("page load timeout after 30 s");
        if (j.url === urls[1]) return "login_required";
      });
      expect(await many({ urls: urls.slice(0, 3) })).toEqual({ grown: [], stopReason: "login_required" });
      expect(rows().map(({ i: _, _fetched_at: __, ...r }) => r)).toEqual([
        { _source_url: urls[0], t: urls[0] },
        { _source_url: urls[0], _error: "page load timeout after 30 s", _status: "partial", _http_status: 200 },
        { _source_url: urls[1], t: urls[1] },
        { _source_url: urls[1], _status: "partial", _warning: "pagination stopped at a sign-in wall (login_required): the site shows more only to a signed-in user" },
        { _source_url: urls[2], t: urls[2] },
      ]);
      expect(rows().map((r) => rowReason(r)?._reason)).toEqual([undefined, "timeout", undefined, "login_required", undefined]);
    });

    it("a page that answered an error, one a captcha still guards, one behind a sign-in wall: http_error, blocked, blocked:login_required", async () => {
      byUrl[urls[0]] = { facts: { httpStatus: 404, title: "Not found" } }; // its lists are an error page's
      byUrl[urls[1]] = { stuck: { captcha: { category: "waf_challenge" } } };
      byUrl[urls[2]] = { shown: { lists: [] }, wall: true };
      await many({ unblocker: { waf_challenge: "error" } });
      expect(rows().map(({ i: _, _fetched_at: __, _source_url, _status, _error }) => ({ _source_url, _status, _error }))).toEqual([
        { _source_url: urls[0], _status: "http_error", _error: "HTTP 404" },
        { _source_url: urls[1], _status: "blocked", _error: "blocked:waf_challenge" },
        { _source_url: urls[2], _status: "blocked", _error: expect.stringMatching(/^blocked:login_required — no list: the page shows a sign-in wall/) },
        { _source_url: urls[3], _status: undefined, _error: undefined },
      ]);
      expect(rows().map((r) => rowReason(r)?._reason)).toEqual(["not_found", "waf_challenge", "login_required", undefined]);
      expect(listJob(0)).toMatchObject({ url: urls[3], later: false }); // the first list found decides the columns
    });

    it("the URL whose turn it is sends its rows as it reads them; one read beside it holds its rows until its turn, then sends what it read at once", async () => {
      let ahead!: () => void;
      const third = new Promise<void>((r) => (ahead = r)); // the third URL has read its first row
      const looks: unknown[][] = []; // the rows out when the second URL, then the third, looked
      const sent = () => rows().map((r) => r.t);
      runList.mockImplementation(async (...a: unknown[]) => {
        const [j, e] = a as [{ url: string }, Emit];
        await e.rows([{ t: j.url }], 0);
        if (j.url === urls[1]) await third.then(() => looks.push(sent()));
        if (j.url !== urls[2]) return;
        ahead();
        await vi.waitFor(() => expect(sent()).toContain(urls[2])); // the second is out: the third's turn, before it reads on
        looks.push(sent());
        await e.rows([{ t: "more" }], 1);
      });
      await many({ urls: urls.slice(0, 3), options: { ...DEFAULT_OPTIONS, delayMs: 0, concurrency: 2 } });
      expect(looks).toEqual([[urls[0], urls[1]], [urls[0], urls[1], urls[2]]]);
      expect(rows().map((r) => [r.t, r.i])).toEqual([[urls[0], 0], [urls[1], 1], [urls[2], 2], ["more", 3]]);
    });

    it("rows a URL reads again from k take the places of the ones there, also once they are out", async () => {
      runList.mockImplementation(async (...a: unknown[]) => {
        const [j, e] = a as [{ url: string }, Emit];
        await e.rows([{ t: "a" }, { t: "b" }], 0);
        if (j.url === urls[0]) await e.rows([{ t: "B" }, { t: "c" }], 1);
      });
      await many({ urls: urls.slice(0, 2) });
      expect([...new Map(rows().map((r) => [r.i, r.t]))]).toEqual([[0, "a"], [1, "B"], [2, "c"], [3, "a"], [4, "b"]]); // a place keeps its last row, as the daemon does
    });

    it("a URL max_items still has room for is read while the one whose turn it is reads on: the rows that one sent count once", async () => {
      // max_items 35, two at a time, 10 rows each: URL 2 (its turn) has sent its 10 and reads on, URL 3 has read its 10: room for 5 of URL 4's
      let out3 = 0; // the rows out when URL 3 read
      runList.mockImplementation(async (...a: unknown[]) => {
        const [j, e] = a as [{ url: string }, Emit];
        if (j.url === urls[2]) out3 = rows().length;
        await e.rows(Array.from({ length: 10 }, () => ({ t: j.url })), 0);
        if (j.url === urls[1]) await vi.waitFor(() => expect(tabs.create.mock.calls.map(([o]) => o.url)).toContain(urls[3])); // on until URL 4 is opened
      });
      await many({ options: { ...DEFAULT_OPTIONS, delayMs: 0, concurrency: 2, maxItems: 35 } });
      expect(out3).toBe(20); // URL 2's 10 were out too
      expect(tabs.create.mock.calls.map(([o]) => o.url)).toEqual(urls);
      const of = (u: string, k: number): string[] => Array(k).fill(u);
      expect(rows().map((r) => r._source_url)).toEqual([...of(urls[0], 10), ...of(urls[1], 10), ...of(urls[2], 10), ...of(urls[3], 5)]);
      expect(rows().map((r) => r.i)).toEqual([...Array(35).keys()]);
    });

    it("the URL whose turn it is keeps its stop reason, its own row and the columns it grew when its rows reach max_items as they go out", async () => {
      runList.mockImplementation(async (...a: unknown[]) => {
        const [j, e] = a as [{ url: string; list: Record<string, unknown> & { fields: unknown[] } }, Emit];
        if (j.url === urls[0]) return void (await e.rows([{ t: "a" }], 0));
        j.list = { ...j.list, fields: [...j.list.fields, field("badge")], grown: 1 };
        await e.rows([{ t: "b", badge: "new" }], 0); // out at once: max_items is reached before this read ends
        return "login_required";
      });
      expect(await many({ urls: urls.slice(0, 2), options: { ...DEFAULT_OPTIONS, delayMs: 0, maxItems: 2 } })).toEqual({ grown: ["badge"], stopReason: "login_required" });
      expect(rows().map((r) => [r.t, r.badge, r._status, r.i])).toEqual([["a", undefined, undefined, 0], ["b", "new", undefined, 1], [undefined, undefined, "partial", 2]]);
    });

    it("max_items counts the run's rows: once reached, no other page is opened", async () => {
      await many({ options: { ...DEFAULT_OPTIONS, delayMs: 0, maxItems: 3 } });
      expect(rows()).toHaveLength(3);
      expect(tabs.create).toHaveBeenCalledTimes(1);
    });

    it("a stop while the URL whose turn it is and one beside it read: no row of the one beside it goes out after the stop", async () => {
      const ac = new AbortController();
      let third = false;
      runList.mockImplementation(async (...a: unknown[]) => {
        const [j, e] = a as [{ url: string }, Emit];
        if (j.url === urls[0]) return void (await e.rows([{ t: "a" }], 0));
        if (j.url === urls[1]) {
          await e.rows([{ t: "b" }], 0);
          await vi.waitFor(() => expect(third).toBe(true)); // URL 3 reads beside it
          return void ac.abort();
        }
        third = true;
        await new Promise((r) => setTimeout(r, 50)); // its read was in flight when the stop came
        await e.rows([{ t: "c" }], 0);
      });
      await many({ urls: urls.slice(0, 3), options: { ...DEFAULT_OPTIONS, delayMs: 0, concurrency: 2 } }, ac.signal);
      expect(rows().map((r) => r.t)).toEqual(["a", "b"]);
    });

    it("rows read beside the URL whose turn it is, not out yet, count for max_items: no URL is opened past them", async () => {
      // max_items 25, three at a time: URL 1 gave 10; URL 2 (its turn) sent 10 and reads on; URL 3 read 10 and reads on; URL 4 gives none
      const five = [...urls, "https://a.test/5"];
      runList.mockImplementation(async (...a: unknown[]) => {
        const [j, e] = a as [{ url: string }, Emit];
        if (j.url === five[3]) return;
        await e.rows(Array.from({ length: 10 }, () => ({ t: j.url })), 0);
        if (j.url === five[1] || j.url === five[2]) await new Promise((r) => setTimeout(r, 100));
      });
      await many({ urls: five, options: { ...DEFAULT_OPTIONS, delayMs: 0, concurrency: 3, maxItems: 25 } });
      expect(rows().filter((r) => !r._status)).toHaveLength(25);
      expect(tabs.create.mock.calls.map(([o]) => o.url)).toEqual(five.slice(0, 4));
    });

    it("a stopped run opens no other page and writes no row for the one it was on", async () => {
      const ac = new AbortController();
      runList.mockImplementation(async (...a: unknown[]) => {
        await (a[1] as Emit).rows([{ t: "a" }], 0);
        ac.abort();
      });
      await many({}, ac.signal);
      expect(rows().map((r) => r._source_url)).toEqual([urls[0]]);
      expect(tabs.create).toHaveBeenCalledTimes(1);
    });

    it("a JSON, CSV or XML document is unsupported_format; a 404 page without the list says HTTP 404, not the list's absence", async () => {
      byUrl[urls[0]] = { facts: { httpStatus: 200, contentType: "application/json" } };
      byUrl[urls[1]] = { facts: { httpStatus: 404, title: "Not found" }, shown: { lists: [] } };
      await many({ urls: urls.slice(0, 2) });
      expect(rows().map(({ _status, _error }) => ({ _status, _error }))).toEqual([
        { _status: "unsupported_format", _error: `${urls[0]}: this URL returns JSON (application/json) — use scrape mode json` },
        { _status: "http_error", _error: "HTTP 404" },
      ]);
      expect(rows().map((r) => rowReason(r)?._reason)).toEqual(["unsupported_format", "not_found"]);
    });

    it("a list that gave no row on a page with a sign-in wall is blocked:login_required (pagination none never looks); without one it is empty", async () => {
      runList.mockImplementation(async () => {});
      byUrl[urls[0]] = { wall: true };
      await many({ urls: urls.slice(0, 2), pagination: { method: "none" } });
      expect(rows().map(({ _status, _error }) => ({ _status, _error }))).toEqual([
        { _status: "blocked", _error: expect.stringMatching(/^blocked:login_required — no list: the page shows a sign-in wall/) },
        { _status: "empty", _error: "the list was found but gave no rows" },
      ]);
    });

    it("a page that did not load in time is tried once more in a new tab after the delay; twice, it is a timeout row", async () => {
      stall = { [urls[0]]: 1, [urls[1]]: 2 };
      runList.mockImplementation(async (...a: unknown[]) => void (await (a[1] as Emit).rows([{ t: "a" }], 0)));
      await many({ urls: urls.slice(0, 2), options: { ...DEFAULT_OPTIONS, delayMs: 0, timeoutMs: 300 } });
      expect(tabs.create.mock.calls.map(([o]) => o.url)).toEqual([urls[0], urls[0], urls[1], urls[1]]);
      expect(rows().map(({ _source_url, _status, _error }) => ({ _source_url, _status, _error }))).toEqual([
        { _source_url: urls[0], _status: undefined, _error: undefined },
        { _source_url: urls[1], _status: "error", _error: "page load timeout after 2 tries of 0.3 s each — pass timeout_seconds (up to 120) to wait longer" },
      ]);
      expect(rowReason(rows()[1])?._reason).toBe("timeout");
    });

    it("a stopped run does not try a page again", async () => {
      stall = { [urls[0]]: 1 };
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 100);
      await many({ options: { ...DEFAULT_OPTIONS, delayMs: 0, timeoutMs: 300 } }, ac.signal);
      expect(tabs.create).toHaveBeenCalledTimes(1);
      expect(rows()).toEqual([]);
    });

    it("a later page whose own list lacks the run's columns where the list moved, or lacks 30% of them, gets a partial note; extra or one optional column missing on the same template do not; the first page's column kinds go with the later pages", async () => {
      const f = (name: string) => ({ name, selector: { candidates: [{ type: "css", value: `.${name}` }] }, attr: "text" });
      const own = (names: string[], container = "#b") => ({ lists: [{ list: { container: { candidates: [{ type: "css", value: container }] }, item: "li.b", fields: names.map(f), auto: true }, count: 4, sample: [], rare: [], rareMore: 0 }] });
      const pages = [...urls, "https://a.test/5", "https://a.test/6"];
      const kinds = { title: ["h3"], price: ["span.price"], rating: ["b"], seller: ["em"] };
      byUrl[pages[0]] = { shown: own(["title", "price", "rating", "seller"]), kinds };
      byUrl[pages[1]] = { shown: own(["title", "price", "rating", "seller", "badge"]) }; // an extra column: growth's business
      byUrl[pages[2]] = { shown: own(["price", "title", "seller", "rating"]) }; // the same columns in another order
      byUrl[pages[3]] = { shown: own(["title", "price", "seller"]) }; // an optional field under the 20% rule here: same template
      byUrl[pages[4]] = { shown: own(["title", "price", "seller"], "#elsewhere") }; // a column missing and the list moved
      byUrl[pages[5]] = { shown: own(["title", "byline"]) }; // half the run's columns gone
      runList.mockImplementation(async (...a: unknown[]) => void (await (a[1] as Emit).rows([{ t: (a[0] as { url: string }).url }], 0)));
      await many({ urls: pages });
      const note = (here: string) => `this page's list has other columns (here: ${here}; the run's: title, price, rating, seller) — read with the first page's; cells may be empty or shifted: scrape it on its own`;
      expect(rows().map(({ _source_url, _status, _warning }) => ({ _source_url, _status, _warning }))).toEqual([
        ...pages.slice(0, 4).map((u) => ({ _source_url: u, _status: undefined, _warning: undefined })),
        { _source_url: pages[4], _status: undefined, _warning: undefined },
        { _source_url: pages[4], _status: "partial", _warning: note("title, price, seller") },
        { _source_url: pages[5], _status: undefined, _warning: undefined },
        { _source_url: pages[5], _status: "partial", _warning: note("title, byline") },
      ]);
      expect(listJob(0).list).not.toHaveProperty("baseKinds"); // the first page reads as it was found
      for (const n of [1, 2, 3, 4, 5]) expect(listJob(n).list).toMatchObject({ baseKinds: kinds });
    });

    it("the pause before a page is its own site's Crawl-delay, and a later page does not wait out another site's", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        crawlDelay["b.test"] = 3000;
        runList.mockImplementation(async (...a: unknown[]) => void (await (a[1] as Emit).rows([{ t: (a[0] as { url: string }).url }], 0)));
        const done = many({ urls: ["https://a.test/1", "https://b.test/1", "https://a.test/2"], options: { ...DEFAULT_OPTIONS, delayMs: 0, jitterPct: 0, concurrency: 3 } });
        await vi.advanceTimersByTimeAsync(2500);
        expect(tabs.create).toHaveBeenCalledTimes(2); // a.test/2 starts while b.test still waits out its 3 s
        expect(rows().map((r) => r._source_url)).toEqual(["https://a.test/1"]); // a.test/2's row waits so the URLs stay in order
        await vi.advanceTimersByTimeAsync(1000);
        expect(tabs.create).toHaveBeenCalledTimes(3);
        await done;
        expect(rows().map((r) => r._source_url)).toEqual(["https://a.test/1", "https://b.test/1", "https://a.test/2"]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("every URL is http(s) before any tab opens", async () => {
      await expect(many({ urls: [urls[0], "chrome://settings"] })).rejects.toThrow(/http/);
      expect(tabs.create).not.toHaveBeenCalled();
    });
  });
});
