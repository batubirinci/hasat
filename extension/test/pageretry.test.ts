// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, type Row } from "@hasat/shared";

// every pause is recorded and skipped: the retry's wait is the lane's delay (700 ms here, no jitter)
const waits: number[] = [];
let onWait: (() => void) | undefined;
vi.mock("../src/core/pool", async (orig) => ({ ...(await orig<typeof import("../src/core/pool")>()), sleep: async (ms: number) => void (waits.push(ms), ms === 700 && onWait?.()) }));
let disallowed = false;
vi.mock("../src/sw/robots", () => ({
  assertRobots: async (_u: string, respect: boolean) => {
    if (respect && disallowed) throw new Error("robots.txt disallows /x (Disallow: /) — pass respect_robots: false to take responsibility");
  },
  robotsCheck: async () => ({ allowed: true }),
  respectsRobots: async (j?: boolean) => j ?? true,
  politeOptions: async (o: unknown) => o,
}));
import { runContacts } from "../src/sw/contacts";
import { runDetails } from "../src/sw/details";
import { runImages } from "../src/sw/images";

const O = { ...DEFAULT_OPTIONS, concurrency: 1, delayMs: 700, jitterPct: 0, timeoutMs: 50 };
const pauses = () => waits.filter((w) => w === 700).length;

// a load that is "stuck" never reaches status complete: stuck[url] = how many of its first loads hang
let stuck: Record<string, number> = {};
let loads: Record<string, number> = {};
let started: string[] = []; // every navigation, in order
let tabUrl = new Map<number, { url: string; n: number }>();
let nextTab = 1;
let createError: Error | undefined;
const begin = (id: number, url: string) => {
  started.push(url);
  loads[url] = (loads[url] ?? 0) + 1;
  tabUrl.set(id, { url, n: loads[url] });
};
const removed: number[] = [];
vi.stubGlobal("chrome", {
  tabs: {
    create: async (p: { url: string }) => {
      if (createError) throw createError;
      const id = nextTab++;
      begin(id, p.url);
      return { id };
    },
    get: async (id: number) => {
      const t = tabUrl.get(id);
      if (!t) throw new Error("No tab with id");
      return { status: t.n <= (stuck[t.url] ?? 0) ? "loading" : "complete", url: t.url };
    },
    update: async (id: number, p: { url: string }) => void begin(id, p.url),
    remove: async (id: number) => void (removed.push(id), tabUrl.delete(id)),
    sendMessage: async (id: number, m: { cmd: string }) => {
      const url = tabUrl.get(id)?.url ?? "";
      if (m.cmd === "pageInfo") return { httpStatus: 200, finalUrl: url };
      if (m.cmd === "extractPage") return { row: { title: "T" }, pageWords: 300 };
      if (m.cmd === "images") return { images: [{ url: `${url}img.png`, width: 100, height: 100, alt: "", source: "img" }] };
      if (m.cmd === "contacts") return { emails: url.endsWith("/sub") ? ["sub@s.test"] : ["hi@s.test"], social: {}, links: ["https://s.test/sub"] };
      return {}; // unblock: nothing to clear
    },
  },
  scripting: { executeScript: async () => [] },
  storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async () => ({}) } },
});

beforeEach(() => {
  waits.length = 0;
  stuck = {};
  loads = {};
  started = [];
  tabUrl = new Map();
  removed.length = 0;
  nextTab = 1;
  createError = undefined;
  disallowed = false;
  onWait = undefined;
});

const emit = (rows: Row[]) => ({ rows: async (r: Row[]) => void rows.push(...r), progress: () => {} });
const details = async (urls: string[], signal = new AbortController().signal) => {
  const rows: Row[] = [];
  await runDetails({ kind: "details", title: "", url: urls[0], urls, steps: [{ kind: "elements", fields: [] }], options: O, clean: false, respectRobots: true }, emit(rows), signal);
  return rows;
};

describe("a page load that timed out is tried once more, after the delay (details, text, contacts, images)", () => {
  it("details / text: a page that loads on the second try is a normal row; the stuck tab was closed for a new one", async () => {
    stuck = { "https://s.test/a": 1 };
    const [row] = await details(["https://s.test/a"]);
    expect(row).toMatchObject({ _url: "https://s.test/a", _status: "ok", title: "T" });
    expect(row._error).toBeUndefined();
    expect(started).toEqual(["https://s.test/a", "https://s.test/a"]);
    expect(removed).toEqual([1, 2]); // the stuck tab at once, the new one when the run ends
    expect(pauses()).toBe(2); // the retry's wait + the one after the URL
  });

  it("two timeouts: the error row says how many tries, how long each, and the way to wait longer", async () => {
    stuck = { "https://s.test/a": 2 };
    const [row] = await details(["https://s.test/a"]);
    expect(row).toMatchObject({ _url: "https://s.test/a", _status: "error", _error: "page load timeout after 2 tries of 0.05 s each — pass timeout_seconds (up to 120) to wait longer" });
    expect(started).toHaveLength(2);
  });

  it("another error is not retried", async () => {
    createError = new Error("boom");
    const [row] = await details(["https://s.test/a"]);
    expect(row).toMatchObject({ _error: "boom", _status: "error" });
    expect(pauses()).toBe(1); // only the pause after the URL
  });

  it("a page robots.txt disallows is never opened, so never retried", async () => {
    disallowed = true;
    const [row] = await details(["https://s.test/a"]);
    expect(row).toMatchObject({ _status: "robots_disallowed", _error: expect.stringContaining("robots.txt disallows") });
    expect(started).toEqual([]);
    expect(pauses()).toBe(1);
  });

  it("images: same retry", async () => {
    stuck = { "https://s.test/a": 1 };
    const rows: Row[] = [];
    await runImages({ mode: "images", urls: ["https://s.test/a"], options: O, respectRobots: true }, emit(rows), new AbortController().signal);
    expect(rows).toMatchObject([{ url: "https://s.test/aimg.png" }]);
    expect(started).toHaveLength(2);
  });

  it("contacts: the start page is retried, a sub-page that hangs is skipped at once", async () => {
    stuck = { "https://s.test/": 1, "https://s.test/sub": 99 };
    const rows: Row[] = [];
    await runContacts({ mode: "contacts", urls: ["https://s.test/"], contacts: { ...DEFAULT_CONTACTS, maxDepth: 1 }, options: O, respectRobots: true }, emit(rows), new AbortController().signal);
    expect(rows[0]).toMatchObject({ _url: "https://s.test/", emails: "hi@s.test", pages_scanned: "1" });
    expect(started).toEqual(["https://s.test/", "https://s.test/", "https://s.test/sub"]); // start twice, the sub-page once
  });

  it("a run cancelled during the wait does not try again", async () => {
    stuck = { "https://s.test/a": 1 };
    const ac = new AbortController();
    onWait = () => ac.abort();
    const [row] = await details(["https://s.test/a"], ac.signal);
    expect(row).toMatchObject({ _status: "error", _error: "page load timeout after 0.05 s — pass timeout_seconds (up to 120) to wait longer" });
    expect(started).toHaveLength(1);
  });
});
