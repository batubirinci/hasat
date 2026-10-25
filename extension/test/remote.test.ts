import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type Candidate, type DetailsStep, type RemoteJob } from "@hasat/shared";

const runList = vi.fn(async (..._a: unknown[]) => {});
vi.mock("../src/sw/list", () => ({ runList: (...a: unknown[]) => runList(...a) }));
const runDetails = vi.fn(async (..._a: unknown[]) => {});
vi.mock("../src/sw/details", () => ({ runDetails: (...a: unknown[]) => runDetails(...a) }));
import { detectRemote, runRemote } from "../src/sw/remote";

// robots.txt is its own test (robotsfetch.test.ts): here every page is allowed, without a network fetch
vi.mock("../src/sw/robots", () => ({
  assertRobots: async () => {},
  robotsCheck: async () => ({ allowed: true }),
  respectsRobots: async (j?: boolean) => j ?? true,
  politeOptions: async (o: unknown) => o,
}));

const lists = [
  { list: { container: { candidates: [{ type: "css", value: "#a" }] }, item: "div.a", fields: [] }, count: 3, sample: [], rare: [], rareMore: 0 },
  { list: { container: { candidates: [{ type: "xpath", value: "/x" }, { type: "css", value: "#b" }] }, item: "li.b", fields: [] }, count: 4, sample: [], rare: [{ name: "span_2", css: "span.badge", items: 1 }], rareMore: 7 },
];
const session: Record<string, unknown> = {};
const sent: { cmd: string; container?: string }[] = [];
let resolved: unknown = null; // the content script's answer to resolveList
let shown: { lists: unknown[] } = { lists }; // what detectLists finds
let facts: { httpStatus?: number; title?: string; contentType?: string; sniffed?: "XML" } = { httpStatus: 200, title: "Shop" }; // what the page was
const answer = (cmd: string) => (cmd === "detectLists" ? shown : cmd === "resolveList" ? { list: resolved } : cmd === "pageInfo" ? facts : { next: null });
let hung = ""; // a content-script command that never answers
const tabs = { create: vi.fn(async () => ({ id: 7 })), get: async () => ({ status: "complete", url: "x" }), remove: vi.fn(async () => {}), sendMessage: async (_t: number, m: { cmd: string }) => (sent.push(m), m.cmd === hung ? new Promise(() => {}) : answer(m.cmd)) };
vi.stubGlobal("chrome", {
  tabs,
  scripting: { executeScript: async () => [] },
  storage: { session: { set: async (o: object) => void Object.assign(session, o), remove: async (k: string) => void delete session[k] } },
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
        expect(sent[0].cmd).toBe("pageInfo");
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
    expect(sent.map((m) => m.cmd)).toEqual(["pageInfo", "resolveList"]); // what the document is, then its list: nothing detected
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

    it("fieldsAdd are appended to the detected columns, with names made unique, and the list no longer grows (not auto)", async () => {
      const { list } = await given({ fieldsAdd: [{ name: "title", css: "span.badge" }, { name: "price", css: ":scope", attr: "data-price" }] });
      expect(list.fields.map((f) => f.name)).toEqual(["title", "title_2", "price"]);
      expect(list.fields[1]).toMatchObject({ attr: "text", selector: { candidates: [{ type: "css", value: "span.badge" }] } });
      expect(list.fields[2]).toMatchObject({ attr: "data-price", selector: null }); // :scope is the item itself
      expect(list.auto).toBeUndefined(); // the agent named columns of its own: the list does not add any behind its back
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
});
