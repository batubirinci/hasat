import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type Row } from "@hasat/shared";
import { captureRemote, MIN_SETTLE_MS, recordNet, runApi } from "../src/sw/capture";
import type { NetRecord } from "../src/core/netapi";

// robots.txt is its own test (robotsfetch.test.ts): here every page is allowed, without a network fetch
let robotsMs = 0; // how long the robots.txt check takes
vi.mock("../src/sw/robots", () => ({
  assertRobots: async () => {
    if (robotsMs) await new Promise((r) => setTimeout(r, robotsMs));
  },
  robotsCheck: async () => ({ allowed: true }),
  respectsRobots: async (j?: boolean) => j ?? true,
  politeOptions: async (o: unknown) => o,
}));

const TAB = 9;
let url = "about:blank";
let next = 1; // the API page the next request loads
let redirect: string | null = null; // where the first navigation ends up
const removedTabs: number[] = [];
let loading = false; // after a reload, the next tabs.get sees it loading
let same: { id: number }[] | null = null; // every page answers with these items
let facts: { httpStatus?: number; title?: string; challenge?: "waf_challenge" } | "gone" = {}; // what the content script says of the document
let looks: unknown[] = []; // what the bot-check looks (unblock, detection only) answer in turn; then none
let onLook: () => void = () => {}; // what the page does while a look sees the challenge (its own token calls)
let settings: Record<string, unknown> = {}; // the extension's settings (chrome.storage.local)
let extra: NetRecord[] = []; // also recorded when the page is scrolled
let wall = false; // the page shows a sign-in wall
const page = (n: number) => ({ url: `https://shop.test/api/items?page=${n}`, method: "GET", status: 200, body: { data: { items: same ?? [{ id: n * 10 + 1 }, { id: n * 10 + 2 }] } } });
const registered: chrome.scripting.RegisteredContentScript[] = [];
const unregistered: string[][] = [];
vi.stubGlobal("chrome", {
  scripting: {
    registerContentScripts: vi.fn(async (s: chrome.scripting.RegisteredContentScript[]) => void registered.push(...s)),
    unregisterContentScripts: vi.fn(async (f: { ids: string[] }) => void unregistered.push(f.ids)),
    executeScript: async () => [],
  },
  tabs: {
    create: async () => ({ id: TAB }),
    get: async () => {
      const status = loading ? "loading" : "complete";
      loading = false;
      return { status, url };
    },
    update: async (_id: number, p: { url: string }) => {
      url = redirect ?? p.url;
      recordNet(TAB, page(next++)); // the page's first request
      recordNet(TAB + 1, page(99)); // another tab on the same host: ignored
    },
    reload: vi.fn(async () => {
      loading = true;
      recordNet(TAB, page(next++));
    }),
    remove: async (id: number) => void removedTabs.push(id),
    sendMessage: async (_id: number, m: { cmd: string }) => {
      if (m.cmd === "scrollBottom") {
        recordNet(TAB, page(next++));
        extra.forEach((r) => recordNet(TAB, r));
      }
      if (m.cmd === "pageInfo") {
        if (facts === "gone") throw new Error("Could not establish connection");
        return facts;
      }
      if (m.cmd === "signInWall") return { wall };
      if (m.cmd === "unblock") {
        const l = looks.shift();
        if (l) onLook();
        return l ?? {};
      }
      return m.cmd === "findNext" ? { next: null } : { ok: true };
    },
  },
  storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async (k: string) => ({ [k]: settings[k] }) } }, // the unblocker settings: the defaults unless a test sets them
});

describe("capture", () => {
  beforeEach(() => {
    url = "about:blank";
    next = 1;
    same = null;
    redirect = null;
    registered.length = 0;
    unregistered.length = 0;
    removedTabs.length = 0;
    facts = {};
    extra = [];
    robotsMs = 0;
    looks = [];
    onLook = () => {};
    settings = {};
    wall = false;
  });

  it("runApi: rows from the matching responses, paged by scrolling; the hook is registered for the host only while it runs", async () => {
    const rows: Row[] = [];
    const emit = { rows: async (r: Row[]) => void rows.push(...r), progress: () => {} };
    const delays = { pageLoadMs: 0, contentLoadMs: 0 };
    await runApi(
      { mode: "api", url: "https://shop.test/spa", api: { urlPattern: "https://shop.test/api/items", itemsPath: "$.data.items" }, pagination: { method: "scroll", maxPages: 3, delays }, options: DEFAULT_OPTIONS },
      emit,
      new AbortController().signal,
    );
    expect(rows.map((r) => r.id)).toEqual([11, 12, 21, 22, 31, 32]);
    expect(registered).toEqual([
      expect.objectContaining({ js: ["nethook.js"], matches: ["https://shop.test/*"], runAt: "document_start", world: "MAIN", persistAcrossSessions: false }),
      expect.objectContaining({ js: ["netrelay.js"], matches: ["https://shop.test/*"], runAt: "document_start", persistAcrossSessions: false }),
    ]);
    expect(unregistered).toEqual([registered.map((s) => s.id)]);
  });

  it("runApi: identical records inside one response are separate items; a response that repeats an earlier one adds nothing", async () => {
    same = [{ id: 1 }, { id: 1 }, { id: 2 }];
    const rows: Row[] = [];
    const emit = { rows: async (r: Row[]) => void rows.push(...r), progress: () => {} };
    const delays = { pageLoadMs: 0, contentLoadMs: 0 };
    await runApi(
      { mode: "api", url: "https://shop.test/spa", api: { urlPattern: "https://shop.test/api/items", itemsPath: "$.data.items" }, pagination: { method: "scroll", maxPages: 3, delays }, options: { ...DEFAULT_OPTIONS, timeoutMs: 100 } },
      emit,
      new AbortController().signal,
    );
    expect(rows.map((r) => r.id)).toEqual([1, 1, 2]);
  });

  it("captureRemote: the endpoints after the actions", async () => {
    const { endpoints: eps, skipped } = await captureRemote("https://shop.test/spa", [{ type: "scroll" }]);
    expect(eps).toEqual([expect.objectContaining({ url_pattern: "https://shop.test/api/items", count: 2, items_path: "$.data.items", item_count: 2 })]);
    expect(skipped).toEqual({ too_large: 0, not_json: 0, largest: undefined });
  });

  it("captureRemote: skipped.too_large counts the responses that could be JSON; a big image, font, video or file is not content left behind (Hugging Face's 1 MB PNG)", async () => {
    const stub = (url: string, content_type: string, bytes: number): NetRecord => ({ url, method: "GET", status: 200, body: undefined, skipped: "too_large", bytes, content_type });
    extra = [
      stub("https://hf.test/cdn/banner", "image/png", 1_300_000),
      stub("https://hf.test/cdn/font.woff2", "font/woff2", 2_000_000),
      stub("https://hf.test/cdn/clip.mp4", "", 9_000_000),
      stub("https://hf.test/api/models", "application/json", 1_200_000),
      stub("https://hf.test/api/more", "application/json", 1_100_000),
    ];
    const { skipped } = await captureRemote("https://shop.test/spa", [{ type: "scroll" }]);
    expect(skipped).toMatchObject({ too_large: 2, not_json: 0, largest: "https://hf.test/api/models" });
  });

  it("captureRemote: a big response counts by its first byte when it was read — an unlisted binary does not, a JSON served as text/html does", async () => {
    const stub = (url: string, content_type: string, bytes: number, jsonLike?: boolean): NetRecord => ({ url, method: "GET", status: 200, body: undefined, skipped: "too_large", bytes, content_type, ...(jsonLike === undefined ? {} : { jsonLike }) });
    extra = [
      stub("https://cdn.test/signed/9f8e7d?sig=abc", "application/octet-stream", 9_000_000, false), // an extensionless signed blob
      stub("https://cdn.test/seg/12.m4s", "application/octet-stream", 8_000_000), // unread: the extension says no
      stub("https://s.test/api/feed", "text/html", 1_200_000, true), // a JSON served as text/html
      stub("https://s.test/api/more", "text/javascript", 1_100_000, true),
      stub("https://s.test/api/odd", "application/json", 1_050_000, false), // says JSON, starts like a page: not content
    ];
    const { skipped } = await captureRemote("https://shop.test/spa", [{ type: "scroll" }]);
    expect(skipped).toMatchObject({ too_large: 2, largest: "https://s.test/api/feed" });
  });

  it("captureRemote: when only media was too big, nothing was left behind", async () => {
    extra = [{ url: "https://hf.test/cdn/banner", method: "GET", status: 200, body: undefined, skipped: "too_large", bytes: 1_300_000, content_type: "image/png" }];
    const { skipped } = await captureRemote("https://shop.test/spa", [{ type: "scroll" }]);
    expect(skipped.too_large).toBe(0);
    expect(skipped.largest).toBeUndefined();
  });

  it("captureRemote says how the document answered (page_status) and its title, so a block page is not taken for content", async () => {
    facts = { httpStatus: 403, title: "Access Denied" };
    expect(await captureRemote("https://shop.test/spa", [])).toMatchObject({ page_status: 403, page_title: "Access Denied" });
    facts = { httpStatus: 200 };
    const ok = await captureRemote("https://shop.test/spa", []);
    expect(ok.page_status).toBe(200);
    expect("page_title" in ok).toBe(false);
    facts = "gone"; // a page that navigated away: no status, the capture still answers
    const gone = await captureRemote("https://shop.test/spa", []);
    expect("page_status" in gone).toBe(false);
    expect(gone.endpoints).toHaveLength(1);
  });

  it("an AWS WAF challenge is waited for before the page is watched; one that stays says so (page_challenge: the verdict is page_blocked)", async () => {
    looks = [{ captcha: { category: "waf_challenge" } }];
    const t = Date.now();
    await captureRemote("https://shop.test/spa", [], 100, true, 30_000, 0);
    expect(Date.now() - t).toBeGreaterThanOrEqual(900); // one look at the challenge, a second's wait, then the page
    expect(looks).toEqual([]);
    facts = { httpStatus: 202, title: "", challenge: "waf_challenge" };
    expect(await captureRemote("https://shop.test/spa", [], 100, true, 30_000, 0)).toMatchObject({ page_status: 202, page_challenge: "waf_challenge" });
  });

  it("a captcha still guarding the page after the look, or a sign-in wall, comes with the answer (page_captcha, page_wall): the daemon says captcha / login_required, not empty", async () => {
    looks = [{ captcha: { category: "recaptcha_v2" } }]; // the policy fails it at once: no wait
    expect(await captureRemote("https://shop.test/spa", [], 100, true, 30_000, 0)).toMatchObject({ page_captcha: "recaptcha_v2" });
    wall = true;
    const walled = await captureRemote("https://shop.test/spa", [], 100, true, 30_000, 0);
    expect(walled.page_wall).toBe(true);
    expect("page_captcha" in walled).toBe(false);
    wall = false;
    const plain = await captureRemote("https://shop.test/spa", [], 100, true, 30_000, 0);
    expect("page_wall" in plain || "page_captcha" in plain).toBe(false);
  });

  it("the challenge's own calls (token.awswaf.com) are dropped once it passed: they never become endpoints", async () => {
    const verify = { url: "https://043df3d55a9e.947e1d2c.us-east-1.token.awswaf.com/043df3d55a9e/c9933a44d03a/a6adabef7897/verify", method: "POST", status: 200, body: { token: "t", inputs: [{ a: 1 }, { a: 2 }, { a: 3 }, { a: 4 }] } };
    looks = [{ captcha: { category: "waf_challenge" } }];
    onLook = () => recordNet(TAB, verify);
    const { endpoints: eps } = await captureRemote("https://shop.test/spa", [], 100, true, 30_000, 0);
    expect(eps.map((e) => e.url_pattern)).toEqual(["https://shop.test/api/items"]);
  });

  it("follows the unblocker settings: waf_challenge error does not wait", async () => {
    settings = { unblocker: { waf_challenge: "error" } };
    looks = [{ captcha: { category: "waf_challenge" } }, { captcha: { category: "waf_challenge" } }];
    const t = Date.now();
    await captureRemote("https://shop.test/spa", [], 100, true, 30_000, 0);
    expect(Date.now() - t).toBeLessThan(800);
    expect(looks).toHaveLength(1); // one look, no wait
  });

  it("a redirect to another host: hooks that host too and reloads once", async () => {
    redirect = "https://www.shop.test/spa";
    const { endpoints: eps } = await captureRemote("https://shop.test/spa", []);
    expect(eps).toEqual([expect.objectContaining({ url_pattern: "https://shop.test/api/items", count: 1 })]); // the reload's request only
    expect(chrome.tabs.reload).toHaveBeenCalledTimes(1);
    expect(registered.map((s) => s.matches)).toEqual([["https://shop.test/*"], ["https://shop.test/*"], ["https://www.shop.test/*"], ["https://www.shop.test/*"]]);
    expect(unregistered.flat().sort()).toEqual(registered.map((s) => s.id).sort());
  });

  it("captureRemote stops the actions at its time budget, then unhooks and closes the tab", async () => {
    const t = Date.now();
    const r = await captureRemote("https://shop.test/spa", [{ type: "wait", ms: 10000 }, { type: "wait", ms: 10000 }], 100, true, undefined, 0);
    expect(Date.now() - t).toBeLessThan(1000);
    expect(r.endpoints).toEqual([expect.objectContaining({ count: 1 })]);
    expect(r.window_cut).toBe(true); // the actions did not finish: the answer says so
    expect(removedTabs).toEqual([TAB]);
    expect(unregistered).toEqual([registered.map((s) => s.id)]);
  });

  describe("the action budget runs from the start of the call, with a floor after the last load", () => {
    it("the floor is the replay's 1.5 s settle plus 5 s", () => {
      expect(MIN_SETTLE_MS).toBe(1500 + 5000);
    });

    it("a slow robots.txt check that used the budget up leaves the page its settle: actions given the floor run, the rest is cut and the answer says so", async () => {
      robotsMs = 700; // longer than the 500 ms budget
      extra = [{ url: "https://shop.test/api/more", method: "GET", status: 200, body: { data: { items: [{ id: 7 }, { id: 8 }] } } }];
      const t = Date.now();
      const r = await captureRemote("https://shop.test/spa", [{ type: "scroll" }], 500, true, undefined, 2000);
      const ms = Date.now() - t;
      expect(ms).toBeGreaterThanOrEqual(700 + 1500); // robots.txt, then at least the settle after the load
      expect(ms).toBeLessThan(700 + 2000 + 600); // not the budget on top of it
      expect(r.endpoints.map((e) => e.url_pattern)).toContain("https://shop.test/api/more"); // the scroll ran inside the floor window
      expect(r.window_cut).toBe(true); // the window ended before the actions did
    });

    it("no actions: the settle still happens when the budget was used up, and nothing was cut", async () => {
      robotsMs = 700;
      const t = Date.now();
      const r = await captureRemote("https://shop.test/spa", [], 500, true, undefined, 2000);
      expect(Date.now() - t).toBeGreaterThanOrEqual(700 + 1500);
      expect(r.endpoints).toEqual([expect.objectContaining({ count: 1 })]);
      expect("window_cut" in r).toBe(false);
    });

    it("an ample budget: every action runs and nothing is cut", async () => {
      const r = await captureRemote("https://shop.test/spa", [{ type: "scroll" }], 60_000, true, undefined, 0);
      expect("window_cut" in r).toBe(false);
    });

    it("a cross-host redirect's second load is inside the same window: the floor counts from the last load", async () => {
      redirect = "https://www.shop.test/spa";
      robotsMs = 700;
      const t = Date.now();
      const r = await captureRemote("https://shop.test/spa", [{ type: "wait", ms: 10000 }], 500, true, undefined, 2000);
      expect(Date.now() - t).toBeGreaterThanOrEqual(700 + 1500);
      expect(chrome.tabs.reload).toHaveBeenCalled();
      expect(r.window_cut).toBe(true);
    });
  });

  it("refuses non-http(s) pages before registering anything", async () => {
    await expect(captureRemote("file:///etc/passwd", [])).rejects.toThrow(/http/);
    expect(registered).toEqual([]);
  });
});
