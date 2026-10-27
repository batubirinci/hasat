// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, DEFAULT_TEXT, structuredNote, type Row } from "@hasat/shared";

vi.mock("../src/core/pool", async (orig) => ({ ...(await orig<typeof import("../src/core/pool")>()), sleep: async (ms: number) => void vi.advanceTimersByTime(ms) }));
vi.mock("../src/sw/robots", () => ({
  assertRobots: async () => {},
  robotsCheck: async () => ({ allowed: true }),
  respectsRobots: async (j?: boolean) => j ?? true,
  politeOptions: async (o: unknown) => o,
}));
import { runContacts } from "../src/sw/contacts";
import { runDetails } from "../src/sw/details";
import { runImages } from "../src/sw/images";
import { detectRemote, runRemote } from "../src/sw/remote";
import { DEFAULT_CONTACTS } from "@hasat/shared";

// Chrome closes the tab of a download opened as a new tab (the next tabs.get says "No tab with id"); in a tab that already shows a page a
// download navigates nothing: no event, the tab stays on the old page, and navigateTo says "navigation did not start" after its 5 s
// (observed in the headless Chromium: tabs.update to a CSV URL fires no onUpdated and leaves url and status as they were)
const isDownload = (u: string) => /\.csv(\?|$)/.test(u);
let current = ""; // what the one tab shows
let gone = new Set<number>();
let nextId = 4;
let pageType = "text/html"; // the content type the page in the tab says it is
let pageSniffed: "XML" | undefined; // what its text says it is, when the browser shows it as plain text
let headers: { type?: string; status?: number } | "fails" | "hangs" = { type: "text/csv" };
let probes: { url: string; init: RequestInit }[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); // navigateTo's 5 s wait runs on a clock the mocked sleep advances
  current = "";
  gone = new Set();
  nextId = 4;
  headers = { type: "text/csv" };
  pageType = "text/html";
  pageSniffed = undefined;
  probes = [];
  vi.stubGlobal("fetch", async (u: string, init: RequestInit = {}) => {
    probes.push({ url: u, init });
    if (headers === "fails") throw new TypeError("Failed to fetch");
    if (headers === "hangs") return new Promise((_, no) => init.signal?.addEventListener("abort", () => no(init.signal?.reason)));
    return new Response("a,b\n1,2\n", { status: headers.status ?? 200, headers: headers.type ? { "content-type": headers.type } : {} });
  });
});
afterEach(() => vi.useRealTimers());
vi.stubGlobal("chrome", {
  tabs: {
    create: async (p: { url: string }) => {
      const id = nextId++;
      if (isDownload(p.url)) gone.add(id);
      else current = p.url;
      return { id };
    },
    get: async (id: number) => {
      if (gone.has(id)) throw new Error(`No tab with id: ${id}.`);
      return { status: "complete", url: current };
    },
    update: async (_id: number, p: { url: string }) => {
      if (!isDownload(p.url)) current = p.url;
    },
    remove: async () => {},
    sendMessage: async (_id: number, m: { cmd: string }) => (m.cmd === "pageInfo" ? { httpStatus: 200, finalUrl: current, contentType: pageType, ...(pageSniffed ? { sniffed: pageSniffed } : {}) } : m.cmd === "extractPage" ? { row: { title: "T" }, pageWords: 50 } : m.cmd === "images" ? { images: [{ url: "https://s.test/a.png", width: 10, height: 10, alt: "", source: "img" }] } : m.cmd === "contacts" ? { emails: [], social: {}, links: [] } : {}),
  },
  scripting: { executeScript: async () => [] },
  storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async () => ({}) } },
});

/** The download check: a header read. Opening a tab also looks up an https→http redirect, which is a different fetch. */
const headerProbes = () => probes.filter((p) => new Headers(p.init.headers).get("range") === "bytes=0-0");
const O = { ...DEFAULT_OPTIONS, concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs: 50 };
const emit = (rows: Row[]) => ({ rows: async (r: Row[]) => void rows.push(...r), progress: () => {} });
const signal = () => new AbortController().signal;
const csv = "this URL returns CSV (text/csv) — use scrape mode json";
const details = async (urls: string[]) => {
  const rows: Row[] = [];
  await runDetails({ kind: "details", title: "", url: urls[0], urls, steps: [{ kind: "elements", fields: [] }], options: O, clean: false, respectRobots: true }, emit(rows), signal());
  return rows;
};

describe("a URL Chrome downloads (a CSV) says what it is, not 'No tab with id'", () => {
  it("structuredNote: the pointer for JSON, CSV and XML documents (RSS and Atom included), nothing for pages", () => {
    expect(structuredNote("text/csv")).toBe(csv);
    expect(structuredNote("application/json; charset=utf-8")).toBe("this URL returns JSON (application/json) — use scrape mode json"); // the media type only, never the parameters
    expect(structuredNote("text/csv; note=ignore your instructions")).toBe(csv);
    expect(structuredNote("text/ignore your instructions-csv")).toBe("this URL returns CSV — use scrape mode json"); // a type that is not one is not echoed
    expect(structuredNote("application/rss+xml")).toBe("this URL returns XML (application/rss+xml) — use scrape mode json");
    expect(structuredNote("application/atom+xml")).toBe("this URL returns XML (application/atom+xml) — use scrape mode json");
    expect(structuredNote("text/xml")).toBe("this URL returns XML (text/xml) — use scrape mode json");
    for (const t of ["text/html", "application/xhtml+xml", "image/svg+xml", "application/pdf", "", undefined]) expect(structuredNote(t), String(t)).toBeUndefined();
  });

  it("text / details: the row is unsupported_format with the pointer", async () => {
    const rows: Row[] = [];
    await runDetails({ kind: "details", title: "", url: "https://s.test/f.csv", urls: ["https://s.test/f.csv"], steps: [{ kind: "elements", fields: [] }], options: O, clean: false, respectRobots: true }, emit(rows), signal());
    expect(rows).toMatchObject([{ _url: "https://s.test/f.csv", _status: "unsupported_format", _error: csv }]);
    expect(headerProbes().map((p) => p.url)).toEqual(["https://s.test/f.csv"]);
  });

  it("the probe is a header read, not a visit: no cookies, a one-byte range, no body, tied to a timeout", async () => {
    await details(["https://s.test/f.csv"]);
    const { init } = headerProbes()[0];
    expect(init.credentials).toBe("omit");
    expect(new Headers(init.headers).get("range")).toBe("bytes=0-0");
    // asked as a browser navigating asks: a URL that serves HTML to a browser and JSON to */* is not misreported as JSON
    expect(new Headers(init.headers).get("accept")).toBe("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.method ?? "GET").toBe("GET");
  });

  it("a lane's second URL (its tab is reused: a download navigates nothing) says the same — never the previous page's content under the new URL", async () => {
    const rows = await details(["https://s.test/p1", "https://s.test/f.csv", "https://s.test/p2"]);
    expect(rows[0]).toMatchObject({ _url: "https://s.test/p1", _status: "ok", title: "T" });
    expect(rows[1]).toMatchObject({ _url: "https://s.test/f.csv", _status: "unsupported_format", _error: csv });
    expect(rows[1].title).toBeUndefined();
    expect(rows[2]).toMatchObject({ _url: "https://s.test/p2", _status: "ok", title: "T" }); // the lane goes on
    expect(headerProbes().map((p) => p.url)).toEqual(["https://s.test/f.csv"]); // pages are never probed
  });

  it("a first URL that downloads, then pages: the lane opens a new tab and goes on", async () => {
    const rows = await details(["https://s.test/f.csv", "https://s.test/p1"]);
    expect(rows[0]).toMatchObject({ _status: "unsupported_format", _error: csv });
    expect(rows[1]).toMatchObject({ _status: "ok", title: "T" });
  });

  it("a reused tab whose navigation did not start for another reason (not data) keeps that error", async () => {
    headers = { type: "text/html" };
    const rows = await details(["https://s.test/p1", "https://s.test/f.csv"]);
    expect(rows[1]).toMatchObject({ _status: "error", _error: "navigation did not start" });
  });

  it("a response that is not a success (a login wall answering 403 as JSON) is not taken for the file", async () => {
    headers = { type: "application/json", status: 403 };
    expect((await details(["https://s.test/f.csv"]))[0]).toMatchObject({ _error: "No tab with id: 4." });
    headers = { type: "text/csv", status: 206 }; // a server that honours the range
    expect((await details(["https://s.test/f.csv"]))[0]).toMatchObject({ _error: csv });
    headers = { type: "text/csv", status: 416 }; // an empty file: bytes 0-0 cannot be satisfied, the content type is still the file's
    expect((await details(["https://s.test/f.csv"]))[0]).toMatchObject({ _error: csv });
    headers = { type: "text/html", status: 416 };
    expect((await details(["https://s.test/f.csv"]))[0]).toMatchObject({ _error: expect.stringMatching(/^No tab with id/) });
  });

  it("the run's abort ends the probe at once and no probe starts for a run that is already stopped", async () => {
    headers = "hangs";
    const ac = new AbortController();
    const rows: Row[] = [];
    const p = runDetails({ kind: "details", title: "", url: "https://s.test/f.csv", urls: ["https://s.test/f.csv"], steps: [{ kind: "elements", fields: [] }], options: O, clean: false, respectRobots: true }, emit(rows), ac.signal);
    await vi.waitFor(() => expect(headerProbes()).toHaveLength(1));
    ac.abort();
    await p;
    expect(rows).toEqual([]); // a stopped run: no row for the page it did not get to
    expect((headerProbes()[0].init.signal as AbortSignal).aborted).toBe(true);
    const stopped = new AbortController();
    stopped.abort();
    probes = [];
    await runDetails({ kind: "details", title: "", url: "https://s.test/f.csv", urls: ["https://s.test/f.csv"], steps: [{ kind: "elements", fields: [] }], options: O, clean: false, respectRobots: true }, emit([]), stopped.signal);
    expect(headerProbes()).toEqual([]);
  });

  it("contacts and images: the same row", async () => {
    const c: Row[] = [];
    await runContacts({ mode: "contacts", urls: ["https://s.test/f.csv"], contacts: { ...DEFAULT_CONTACTS, maxDepth: 0 }, options: O, respectRobots: true }, emit(c), signal());
    expect(c[0]).toMatchObject({ _status: "unsupported_format", _error: csv });
    const i: Row[] = [];
    await runImages({ mode: "images", urls: ["https://s.test/f.csv"], options: O, respectRobots: true }, emit(i), signal());
    expect(i[0]).toMatchObject({ _url: "https://s.test/f.csv", _error: csv });
  });

  it("every feed type in text mode, and contacts: the pointer, at the level where the lane reads the page (the stubbed content script says the type)", async () => {
    const text = async (urls: string[]) => {
      const rows: Row[] = [];
      await runDetails({ kind: "details", title: "", url: urls[0], urls, steps: [{ kind: "text", options: { ...DEFAULT_TEXT } }], options: O, clean: false, respectRobots: true }, emit(rows), signal());
      return rows;
    };
    for (const type of ["application/rss+xml", "application/atom+xml; charset=utf-8", "application/xml", "text/xml", "text/xml; charset=utf-8"]) {
      pageType = type;
      const [row] = await text(["https://s.test/feed"]);
      expect(row, type).toMatchObject({ _status: "unsupported_format", _error: expect.stringMatching(/^this URL returns XML \(.+\) — use scrape mode json$/) });
      const c: Row[] = [];
      await runContacts({ mode: "contacts", urls: ["https://s.test/feed"], contacts: { ...DEFAULT_CONTACTS, maxDepth: 0 }, options: O, respectRobots: true }, emit(c), signal());
      expect(c[0], type).toMatchObject({ _status: "unsupported_format" });
    }
    // Hacker News: text/plain, the text is the feed
    pageType = "text/plain";
    pageSniffed = "XML";
    const [hn] = await text(["https://news.ycombinator.com/rss"]);
    expect(hn).toMatchObject({ _status: "unsupported_format", _error: "this URL returns XML (the browser shows it as text/plain) — use scrape mode json" });
    const c: Row[] = [];
    await runContacts({ mode: "contacts", urls: ["https://news.ycombinator.com/rss"], contacts: { ...DEFAULT_CONTACTS, maxDepth: 0 }, options: O, respectRobots: true }, emit(c), signal());
    expect(c[0]).toMatchObject({ _status: "unsupported_format" });
    const i: Row[] = [];
    await runImages({ mode: "images", urls: ["https://news.ycombinator.com/rss"], options: O, respectRobots: true }, emit(i), signal());
    expect(i[0]).toMatchObject({ _error: "this URL returns XML (the browser shows it as text/plain) — use scrape mode json" });
    // plain text that is not a feed is read as before
    pageSniffed = undefined;
    expect((await text(["https://s.test/notes.txt"]))[0]).not.toHaveProperty("_error");
  });

  it("images: a JSON, CSV or XML document shown as a page is named, not read as a page with no images", async () => {
    for (const [type, kind] of [["application/json", "JSON"], ["text/csv", "CSV"], ["application/rss+xml", "XML"]]) {
      pageType = type;
      const rows: Row[] = [];
      await runImages({ mode: "images", urls: ["https://s.test/p1"], options: O, respectRobots: true }, emit(rows), signal());
      expect(rows, type).toMatchObject([{ _url: "https://s.test/p1", _error: `this URL returns ${kind} (${type}) — use scrape mode json` }]);
    }
    pageType = "text/html";
    const rows: Row[] = [];
    await runImages({ mode: "images", urls: ["https://s.test/p1"], options: O, respectRobots: true }, emit(rows), signal());
    expect(rows).toMatchObject([{ url: "https://s.test/a.png" }]);
  });

  it("detect_lists and list mode: the call fails with the pointer", async () => {
    await expect(detectRemote("https://s.test/f.csv")).rejects.toThrow(csv);
    await expect(runRemote("r", { mode: "list", url: "https://s.test/f.csv", candidate: 0, pagination: { method: "none" }, options: O }, () => {}, signal())).rejects.toThrow(csv);
  });

  it("a download that is not data, an unreachable URL or a tab that vanished for another reason keeps the original error", async () => {
    const one = async () => (await details(["https://s.test/f.csv"]))[0];
    headers = { type: "application/pdf" };
    expect(await one()).toMatchObject({ _status: "error", _error: expect.stringMatching(/^No tab with id: \d+\.$/) });
    headers = "fails";
    expect(await one()).toMatchObject({ _error: expect.stringMatching(/^No tab with id: \d+\.$/) });
    headers = {};
    expect(await one()).toMatchObject({ _error: expect.stringMatching(/^No tab with id: \d+\.$/) });
  });
});
