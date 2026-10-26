import { afterEach, describe, expect, it, vi } from "vitest";
import type { Field, Row } from "@hasat/shared";

vi.mock("../src/sw/unblock", () => ({ unblockerPolicy: async () => ({}), clearBlockers: async () => {} }));
import { runList } from "../src/sw/list";
import { readList, type ConcreteList } from "../src/core/extract";
import { autoFieldsReport } from "../src/core/fields";
import { selectorSetFor } from "../src/core/selectors";

const field = (name: string): Field => ({ name, selector: null, attr: "text", type: "text" });
const list = (fields: Field[]): ConcreteList => ({ container: { candidates: [{ type: "css", value: ".list" }] }, item: "div.quote", fields, auto: true });

afterEach(() => vi.unstubAllGlobals());

describe("runList keeps the fields a read grew", () => {
  it("the next read is asked with the grown fields, and their count", async () => {
    const asked: { fields: string[]; grown?: number; grow?: boolean }[] = [];
    const grown = [field("a"), field("tag_6")];
    const reads = [
      { rows: [{ a: "1", tag_6: "x" }], fields: grown, grown: 1 }, // page 1 had an item with a sixth tag
      { rows: [{ a: "1", tag_6: "x" }, { a: "2" }] }, // later reads: nothing more to grow
      { rows: [{ a: "1", tag_6: "x" }, { a: "2" }, { a: "3" }] },
    ];
    vi.stubGlobal("chrome", {
      scripting: { executeScript: async () => [] },
      tabs: {
        sendMessage: async (_: number, m: { cmd: string; list?: ConcreteList; grow?: boolean }) => {
          if (m.cmd === "netIdle") return { pending: 0, idleMs: 9999 };
          if (m.cmd !== "extractList") return { ok: true };
          asked.push({ fields: m.list!.fields.map((f) => f.name), grown: m.list!.grown, grow: m.grow });
          return reads[asked.length - 1];
        },
      },
    });
    const rows: Row[] = [];
    const emit = { rows: async (r: Row[]) => void rows.push(...r), progress: () => {} };
    const job = { kind: "list" as const, title: "", url: "https://a.test", tabId: 1, list: list([field("a")]), pagination: { method: "scroll" as const, maxPages: 3, delays: { contentLoadMs: 1 } }, options: { concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs: 200 }, clean: false };
    await runList(job, emit as never, new AbortController().signal);
    // the first read never grows (a run's first page is what detect_lists showed); the ones after may
    expect(asked).toEqual([{ fields: ["a"], grown: undefined, grow: false }, { fields: ["a", "tag_6"], grown: 1, grow: true }, { fields: ["a", "tag_6"], grown: 1, grow: true }]);
    expect(rows).toEqual([{ a: "1", tag_6: "x" }, { a: "2" }, { a: "3" }]);
  });

  it("later (a list over several URLs, past the first): its first page is a later page, so its first read may grow", async () => {
    const grow: (boolean | undefined)[] = [];
    vi.stubGlobal("chrome", {
      scripting: { executeScript: async () => [] },
      tabs: { sendMessage: async (_: number, m: { cmd: string; grow?: boolean }) => (m.cmd === "extractList" ? (grow.push(m.grow), { rows: [{ a: "1" }] }) : { ok: true }) },
    });
    const job = { kind: "list" as const, title: "", url: "https://a.test/2", tabId: 1, list: list([field("a")]), pagination: { method: "none" as const }, options: { concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs: 200 }, clean: false, later: true };
    await runList(job, { rows: async () => {}, progress: () => {} } as never, new AbortController().signal);
    expect(grow).toEqual([true]);
  });
});

describe("a page read again gives rows the run already has, though its columns grew in between", () => {
  const am = (n: number) => `<div class="quote"><span class="text">Q</span><div class="am">${Array.from({ length: n }, (_, t) => `<span class="tag">t${t}</span>`).join("")}</div></div>`;
  const page1 = [2, 3, 2, 3, 2, 3, 2, 3, 2, 30].map(am); // nine small items and one with thirty
  const page2 = [2, 2, 3].map(am);
  const html = (items: string[]) => `<div class="list">${items.join("")}</div>`;

  function listOf(items: string[]): ConcreteList {
    document.body.innerHTML = html(items);
    const { fields } = autoFieldsReport([...document.querySelectorAll(".quote")]);
    return { container: selectorSetFor(document.querySelector(".list")!), item: "div.quote", fields, auto: true };
  }
  async function run(pagination: object, onClick: (page: number) => string) {
    let page = 1;
    document.body.innerHTML = html(page1);
    vi.stubGlobal("chrome", {
      scripting: { executeScript: async () => [] },
      tabs: {
        get: async () => ({ url: `https://shop.test/?page=${page}`, status: "complete" }),
        sendMessage: async (_: number, m: { cmd: string; list: ConcreteList; grow?: boolean }) => {
          if (m.cmd === "netIdle") return { pending: 0, idleMs: 9999 };
          if (m.cmd === "extractList") return readList(document, m.list, m.grow);
          if (m.cmd === "click" || m.cmd === "scrollBottom") {
            page++;
            document.body.innerHTML = onClick(page);
          }
          return { ok: true };
        },
      },
    });
    const rows: Row[] = [];
    const emit = { rows: async (r: Row[]) => void rows.push(...r), progress: () => {} };
    const list = listOf(page1);
    document.body.innerHTML = html(page1);
    const job = { kind: "list" as const, title: "", url: "https://a.test", tabId: 1, list, pagination, options: { concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs: 300 }, clean: false };
    await runList(job as never, emit as never, new AbortController().signal);
    return rows;
  }
  const delays = { navigationMs: 0, pageLoadMs: 0, contentLoadMs: 5 };

  it("a Next that wraps to page 1 adds nothing: 13 rows, not the 10 of page 1 once more", async () => {
    const pages = [html(page1), html(page2)];
    const rows = await run({ method: "navigate", next: { candidates: [{ type: "css", value: ".next" }] }, maxPages: 3, delays }, (page) => pages[(page - 1) % 2]);
    expect(rows).toHaveLength(13);
  });

  it("a scroll that re-reads the page with more items after it does not emit the item with thirty twice", async () => {
    const rows = await run({ method: "scroll", maxPages: 2, delays }, () => html([...page1, ...page2]));
    expect(rows).toHaveLength(13);
  });
});

describe("runList carries what a read left out of the columns", () => {
  const card = (i: number, o: { sale?: boolean; stock?: boolean } = {}) =>
    `<div class="card"><h3 class="title">P${i}</h3><span class="price">$${i}</span>${o.sale ? '<span class="sale">SALE</span>' : ""}${o.stock ? '<span class="stock">Only 2 left</span>' : ""}<a class="author" href="/a/${i}">A${i}</a></div>`;
  const html = (p: number, o: (k: number) => { sale?: boolean; stock?: boolean } = () => ({})) => `<div class="list">${Array.from({ length: 10 }, (_, k) => card(10 * p + k, o(k))).join("")}</div>`;
  const pages = [html(0), html(1, (k) => ({ sale: [0, 3, 6].includes(k), stock: k === 5 })), html(2, (k) => ({ stock: k === 2 }))];

  it("a sale badge of page 2 is a column from page 2 on, a stock note on 10% stays out and is on the job's list as rareLater", async () => {
    let page = 0;
    document.body.innerHTML = pages[0];
    const { fields } = autoFieldsReport([...document.querySelectorAll(".card")]);
    const asked: ConcreteList[] = [];
    vi.stubGlobal("chrome", {
      scripting: { executeScript: async () => [] },
      tabs: {
        get: async () => ({ url: `https://shop.test/?page=${page}`, status: "complete" }),
        sendMessage: async (_: number, m: { cmd: string; list: ConcreteList; grow?: boolean }) => {
          if (m.cmd === "extractList") {
            asked.push(m.list);
            return readList(document, m.list, m.grow);
          }
          if (m.cmd === "click") document.body.innerHTML = pages[++page];
          return { ok: true };
        },
      },
    });
    const rows: Row[] = [];
    const emit = { rows: async (r: Row[]) => void rows.push(...r), progress: () => {} };
    const list: ConcreteList = { container: selectorSetFor(document.querySelector(".list")!), item: "div.card", fields, auto: true };
    const job = { kind: "list" as const, title: "", url: "https://shop.test", tabId: 1, list, pagination: { method: "navigate" as const, next: { candidates: [{ type: "css" as const, value: ".next" }] }, maxPages: 3, delays: { navigationMs: 0, pageLoadMs: 0, contentLoadMs: 5 } }, options: { concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs: 300 }, clean: false };
    await runList(job, emit as never, new AbortController().signal);
    expect(rows).toHaveLength(30);
    expect(rows.slice(0, 10).some((r) => "span" in r)).toBe(false);
    expect(rows.filter((r) => r.span === "SALE").map((r) => r.title)).toEqual(["P10", "P13", "P16"]);
    expect(rows.some((r) => "stock" in r)).toBe(false);
    // the tally goes to the content script with the list (it merges there) and stays on the job when the run ends
    expect(asked.at(-1)!.rareLater).toEqual([{ name: "stock", css: "span.stock", items: 1, of: 10 }]);
    expect(job.list.rareLater).toEqual([{ name: "stock", css: "span.stock", items: 1, of: 10 }]);
    expect(job.list.fields.map((f) => f.name)).toContain("span");
    // the run's reads carry one token of its own: the items they weigh are this run's
    expect(asked[0].token).toBeTruthy();
    expect(new Set(asked.map((l) => l.token)).size).toBe(1);
  });
});
