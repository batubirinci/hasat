import { describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type RemoteJob, type RunEnd, type ToDaemon } from "@hasat/shared";
import { pageLists } from "../src/core/autodetect";
import { columnKinds, readList, type ConcreteList } from "../src/core/extract";

vi.mock("../src/sw/robots", () => ({ assertRobots: async () => {}, robotsCheck: async () => ({ allowed: true }), respectsRobots: async () => true, politeOptions: async (o: unknown) => o }));
import { runRemote } from "../src/sw/remote";

/** A URL of the fake site: its pages (a click on a.next shows the next), how long each command to its tab takes, a sign-in wall after its last page. */
type Url = { pages: string[]; ms?: number; wall?: boolean };
const card = (id: string, extra: string) => `<li class="card"><a href="/p/${id}">Item ${id}</a><span class="price">$1.00</span>${extra}</li>`;
const page = (id: string, extra = "") => `<ul class="cards">${Array.from({ length: 10 }, (_, i) => card(`${id}-${i}`, extra)).join("")}</ul><a class="next" href="#n">Next</a>`;
const url = (id: string, o: { pages?: number; ms?: number; wall?: boolean; extra?: string } = {}): Url => ({ pages: Array.from({ length: o.pages ?? 1 }, (_, p) => page(`${id}.${p}`, o.extra)), ms: o.ms, wall: o.wall });

/**
 * One list run over the site (url → Url) in jsdom, the content script's handlers answering each tab: the run's end, the URLs opened and
 * read, the rows sent and their places (idx), and log: each read (url#page), look for a sign-in wall (wall url) and rows message (rows url)
 * in the order they came.
 */
async function run(site: Record<string, Url>, o: { concurrency: number; maxItems?: number; click?: boolean }) {
  const tabUrl = new Map<number, string>();
  const tabPage = new Map<number, number>();
  const opened: string[] = [];
  const read: string[] = [];
  const log: string[] = [];
  let nextTab = 1;
  const send = async (t: number, m: { cmd: string; list?: ConcreteList; grow?: boolean; item?: string }) => {
    const u = tabUrl.get(t)!;
    await new Promise((r) => setTimeout(r, site[u].ms ?? 1));
    const p = tabPage.get(t) ?? 0;
    document.body.innerHTML = site[u].pages[p];
    if (m.cmd === "detectLists") return pageLists(document, m.item);
    if (m.cmd === "extractList") return read.push(u), log.push(`${u}#${p}`), readList(document, m.list!, m.grow);
    if (m.cmd === "listKinds") return { kinds: columnKinds(document, m.list!) };
    if (m.cmd === "pageInfo") return { httpStatus: 200 };
    if (m.cmd === "signInWall") return log.push(`wall ${u}`), { wall: !!site[u].wall && p === site[u].pages.length - 1 };
    if (m.cmd === "click") return p + 1 < site[u].pages.length ? (tabPage.set(t, p + 1), { ok: true }) : { ok: false };
    if (m.cmd === "netIdle") return { pending: 0, idleMs: 60_000 };
    return {};
  };
  vi.stubGlobal("fetch", async () => new Response("ok"));
  vi.stubGlobal("chrome", {
    tabs: {
      create: async (c: { url: string }) => (tabUrl.set(nextTab, c.url), opened.push(c.url), { id: nextTab++ }),
      get: async (id: number) => ({ status: "complete", url: tabUrl.get(id) }),
      remove: async () => {},
      update: async () => {},
      sendMessage: send,
    },
    scripting: { executeScript: async () => [] },
    storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async () => ({}) } },
  });
  const urls = Object.keys(site);
  const pagination: Extract<RemoteJob, { mode: "list" }>["pagination"] = o.click ? { method: "click_button", nextCss: "a.next", delays: { contentLoadMs: 5, navigationMs: 5, pageLoadMs: 5 } } : { method: "none" };
  const job: RemoteJob = { mode: "list", url: urls[0], urls, candidate: 0, item: "li.card", pagination, options: { ...DEFAULT_OPTIONS, delayMs: 0, jitterPct: 0, concurrency: o.concurrency, ...(o.maxItems ? { maxItems: o.maxItems } : {}) } };
  const out: ToDaemon[] = [];
  const got = (m: ToDaemon) => {
    out.push(m);
    if (m.type === "rows") log.push(...new Set(m.rows.map((r) => `rows ${r._source_url}`)));
  };
  try {
    const end = (await runRemote("r", job, got, new AbortController().signal)) as RunEnd;
    const rows = out.flatMap((m) => (m.type === "rows" ? m.rows : []));
    const idx = out.flatMap((m) => (m.type === "rows" ? m.rows.map((_, k) => m.startIdx + k) : []));
    return { end, opened, read, rows, idx, log };
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("a list over several URLs read side by side", () => {
  it("the columns later pages grew are all the run's, whichever page is emitted last", async () => {
    const r = await run({ "https://a.test/1": url("1"), "https://a.test/2": url("2", { extra: `<b class="brand">Acme</b>` }), "https://a.test/3": url("3", { extra: `<i class="rating">4.5</i>` }), "https://a.test/4": url("4") }, { concurrency: 3 });
    expect([...(r.end.grown ?? [])].sort()).toEqual(["brand", "rating"]);
  });

  it("max_items: no URL is opened past the rows already read, and pages still reading when it is reached stop", async () => {
    const site: Record<string, Url> = { "https://a.test/1": url("1"), "https://a.test/2": url("2", { ms: 150 }) };
    for (let i = 3; i <= 8; i++) site[`https://a.test/${i}`] = url(String(i));
    const r = await run(site, { concurrency: 3, maxItems: 15 });
    expect(r.rows.filter((x) => !x._status)).toHaveLength(15);
    expect(r.opened).toEqual(["https://a.test/1", "https://a.test/2", "https://a.test/3", "https://a.test/4"]);

    const slow: Record<string, Url> = { "https://b.test/1": url("1"), "https://b.test/2": url("2"), "https://b.test/3": url("3", { ms: 300 }), "https://b.test/4": url("4", { ms: 300 }) };
    const s = await run(slow, { concurrency: 3, maxItems: 15 });
    expect(s.read.filter((u) => u.endsWith("/3") || u.endsWith("/4"))).toEqual([]);
  });

  it("a page left out by max_items gives the run no stop reason: a sign-in wall there is not the run's", async () => {
    // page 3 ends at its wall while page 2 is still reading the rows that reach max_items
    const r = await run({ "https://a.test/1": url("1"), "https://a.test/2": url("2", { pages: 5, ms: 20 }), "https://a.test/3": url("3", { wall: true }) }, { concurrency: 3, maxItems: 50, click: true });
    expect(r.log).toContain("wall https://a.test/3");
    expect(r.rows.filter((x) => !x._status)).toHaveLength(50);
    expect(r.end.stopReason).toBeUndefined();
    // page 3 reads 20 rows (2 pages), then its wall; page 2 is emitted first and max_items keeps 5 of page 3's: those never reached the wall
    // (page 3 is the fast one: it starts before page 2's rows are out, so with room for 25)
    const cut = await run({ "https://b.test/1": url("1"), "https://b.test/2": url("2", { pages: 2, ms: 40 }), "https://b.test/3": url("3", { pages: 2, ms: 5, wall: true }) }, { concurrency: 3, maxItems: 35, click: true });
    expect(cut.log).toContain("wall https://b.test/3");
    expect(cut.rows.filter((x) => !x._status)).toHaveLength(35);
    expect(cut.rows.filter((x) => x._status)).toEqual([]); // nor its own row (the wall's partial)
    expect(cut.end.stopReason).toBeUndefined();
  });

  it("the URL whose turn it is sends its rows as it reads them: one that paginates is not held until its last page; the ones read beside it wait their turn", async () => {
    // the first URL runs alone; then the second's turn, while the third is read beside it
    const r = await run({ "https://a.test/1": url("1", { pages: 3 }), "https://a.test/2": url("2", { pages: 3 }), "https://a.test/3": url("3") }, { concurrency: 2, click: true });
    for (const u of ["https://a.test/1", "https://a.test/2"]) {
      expect(r.log, u).toContain(`${u}#2`);
      expect(r.log.indexOf(`rows ${u}`), u).toBeLessThan(r.log.indexOf(`${u}#2`)); // its first rows were out before its last page was read
    }
    const of = (u: string, k: number): string[] => Array(k).fill(u);
    expect(r.rows.map((x) => x._source_url)).toEqual([...of("https://a.test/1", 30), ...of("https://a.test/2", 30), ...of("https://a.test/3", 10)]);
    expect(r.idx).toEqual(r.idx.map((_, i) => i)); // each row at a place of its own, in URL order
  });
});
