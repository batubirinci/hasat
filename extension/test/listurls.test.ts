import { describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type RemoteJob, type Row, type ToDaemon } from "@hasat/shared";
import { detectLists, matchItem } from "../src/core/autodetect";
import { columnKinds, readList, type ConcreteList } from "../src/core/extract";

vi.mock("../src/sw/robots", () => ({ assertRobots: async () => {}, robotsCheck: async () => ({ allowed: true }), respectsRobots: async () => true, politeOptions: async (o: unknown) => o }));
import { runRemote } from "../src/sw/remote";

// a review's three pages: the same item signature (li.result) and three layouts
const li = (inner: string) => `<li class="result">${inner}</li>`;
const six = (f: (i: number) => string) => `<ul class="results">${[1, 2, 3, 4, 5, 6].map((i) => li(f(i))).join("")}</ul>`;
const pages: Record<string, string> = {
  "https://a.test/1": six((i) => `<a href="/p/${i}">Item ${i}</a><span>$${i}0.00</span><span>Acme ${i}</span>`),
  "https://a.test/2": six((i) => `<span class="badge">NEW</span><a href="/p/${i}">Thing ${i}</a><span>$${i}5.00</span><span>Shop ${i}</span>`),
  "https://b.test/3": six((i) => `<p class="comment">Comment ${i} text here</p><em>user${i}</em>`),
};

describe("a list over several URLs reads later pages with the first page's columns, guarded by their kinds", () => {
  it("the kinds of the elements each column reads on the first page: a later page's cell of another kind reads empty", () => {
    document.body.innerHTML = pages["https://a.test/1"];
    const first = detectLists(document)[0].list;
    expect(first.fields.map((f) => f.name)).toEqual(["a", "url", "price", "span"]);
    const kinds = columnKinds(document, first);
    expect(kinds).toEqual({ a: ["a"], url: ["a"], price: ["span"], span: ["span"] });
    document.body.innerHTML = pages["https://a.test/2"];
    const own = detectLists(document)[0].list;
    const later: ConcreteList = { ...first, container: own.container, item: own.item, baseKinds: kinds };
    expect(readList(document, later, true).rows[0]).toMatchObject({ a: "Thing 1", price: "" }); // the badge (span.badge) is no price
    expect(readList(document, { ...later, baseKinds: undefined }, true).rows[0]).toMatchObject({ price: "NEW" }); // unguarded, as a single page reads
  });

  /** One list run over the pages (url → html), detected in jsdom as the content script would: its rows without _fetched_at. */
  async function runOver(site: Record<string, string>, item: string): Promise<Row[]> {
    const tabUrl = new Map<number, string>();
    let nextTab = 1;
    const send = async (t: number, m: { cmd: string; list?: ConcreteList; grow?: boolean; item?: string }) => {
      document.body.innerHTML = site[tabUrl.get(t)!];
      if (m.cmd === "detectLists") {
        const lists = detectLists(document);
        return { lists, ...(m.item === undefined ? {} : { match: matchItem(document, lists, m.item) }) };
      }
      if (m.cmd === "extractList") return readList(document, m.list!, m.grow);
      if (m.cmd === "listKinds") return { kinds: columnKinds(document, m.list!) };
      if (m.cmd === "pageInfo") return { httpStatus: 200 };
      if (m.cmd === "signInWall") return { wall: false };
      return {};
    };
    vi.stubGlobal("chrome", {
      tabs: { create: async (o: { url: string }) => { const id = nextTab++; tabUrl.set(id, o.url); return { id }; }, get: async () => ({ status: "complete" }), remove: async () => {}, sendMessage: send },
      scripting: { executeScript: async () => [] },
      storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async () => ({}) } },
    });
    const out: ToDaemon[] = [];
    const urls = Object.keys(site);
    const job: RemoteJob = { mode: "list", url: urls[0], urls, candidate: 0, item, pagination: { method: "none" }, options: { ...DEFAULT_OPTIONS, delayMs: 0 } };
    await runRemote("r", job, (m) => out.push(m), new AbortController().signal);
    vi.unstubAllGlobals();
    return out.flatMap((m) => (m.type === "rows" ? m.rows : [])).map(({ _fetched_at: _, ...r }) => r as Row);
  }

  it("pages of one template whose optional field passes the 20% rule on one and not on another get no note", async () => {
    const card = (i: number, rated: boolean) => `<li class="card"><a href="/p/${i}">Item ${i}</a><span class="price">$${i}.00</span>${rated ? `<b class="rating">4.${i}</b>` : ""}</li>`;
    const list = (rated: number[]) => `<ul class="cards">${Array.from({ length: 10 }, (_, i) => card(i, rated.includes(i))).join("")}</ul>`;
    const rows = await runOver({ "https://a.test/1": list([0, 1, 2]), "https://a.test/2": list([5]) }, "li.card");
    expect(rows.filter((r) => r._status === "partial")).toEqual([]);
    expect(rows.filter((r) => r._source_url === "https://a.test/2")).toHaveLength(10);
  });

  it("one run over the three pages: the first decides the columns, the others get a partial note; no cell of another kind is read", async () => {
    const urls = Object.keys(pages);
    const rows = await runOver(pages, "li.result");
    const of = (u: string) => rows.filter((r) => r._source_url === u);
    expect(of(urls[0])[0]).toEqual({ _source_url: urls[0], a: "Item 1", url: "https://shop.test/p/1", price: "$10.00", span: "Acme 1" });
    expect(of(urls[1])).toHaveLength(7);
    expect(of(urls[1]).slice(0, 6).every((r) => r.price === "")).toBe(true); // the badge (NEW) never lands in price
    expect(of(urls[1])[6]).toMatchObject({ _status: "partial", _warning: expect.stringMatching(/^this page's list has other columns \(here: span, a, url, price, span_2; the run's: a, url, price, span\)/) });
    expect(of(urls[2]).slice(0, 6).every((r) => r.a === "" && r.price === "" && r.span === "")).toBe(true); // another site's comments: nothing of theirs is misread
    expect(of(urls[2])[6]).toMatchObject({ _status: "partial", _warning: expect.stringMatching(/^this page's list has other columns \(here: p, em;/) });
  });
});
