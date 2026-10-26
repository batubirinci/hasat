import { afterEach, describe, expect, it, vi } from "vitest";
import type { Row } from "@hasat/shared";
import { linked, paginate } from "../src/sw/list";

/** A list whose "next" click shows the following page only after `lag` ms (a slow fetch or a late render); page `pages` has no next. */
function site(pages: number, lag: number) {
  let page = 1;
  let shownAt = 0;
  vi.stubGlobal("chrome", {
    scripting: { executeScript: async () => [] },
    tabs: {
      get: async () => ({ url: `https://shop.test/?page=${page}`, status: "complete" }),
      sendMessage: async (_: number, msg: { cmd: string }) => {
        if (msg.cmd !== "click") return {};
        if (page >= pages) return { ok: false };
        // a click while the last one is still loading is ignored, like a busy button
        if (Date.now() >= shownAt) {
          page++;
          shownAt = Date.now() + lag;
        }
        return { ok: true };
      },
    },
  });
  return async (): Promise<Row[]> => {
    const p = Date.now() < shownAt ? page - 1 : page;
    return Array.from({ length: 3 }, (_, i) => ({ title: `p${p}-${i}` }));
  };
}

async function run(read: () => Promise<Row[]>, timeoutMs: number, method: "click_button" | "navigate" = "click_button", maxItems?: number) {
  const rows: Row[] = [];
  const emit = { rows: async (r: Row[]) => void rows.push(...r), progress: () => {} };
  const pagination = { method, next: { candidates: [{ type: "css" as const, value: ".next" }] }, delays: { navigationMs: 0, pageLoadMs: 0, contentLoadMs: 20 } };
  const t = Date.now();
  await paginate(1, pagination, { concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs, maxItems }, read, emit as never, new AbortController().signal);
  return { titles: rows.map((r) => r.title), ms: Date.now() - t };
}

const all = (pages: number) => Array.from({ length: pages }, (_, p) => [0, 1, 2].map((i) => `p${p + 1}-${i}`)).flat();

afterEach(() => vi.unstubAllGlobals());

describe("paginate waits for the next page", () => {
  it.each(["click_button", "navigate"] as const)("%s: a page that shows up late is read, not taken for the end", async (method) => {
    expect((await run(site(3, 300), 2000, method)).titles).toEqual(all(3));
  });

  it("stops once nothing new came within timeoutMs", async () => {
    const { titles, ms } = await run(site(2, 5000), 300);
    expect(titles).toEqual(all(1));
    expect(ms).toBeLessThan(2000);
  });

  it("does not wait once maxItems is reached", async () => {
    const { titles, ms } = await run(site(3, 0), 5000, "click_button", 4);
    expect(titles).toHaveLength(4);
    expect(ms).toBeLessThan(1000);
  });
});

/**
 * A list whose pages render in two steps after a click: `first` rows at once, all of them `lag` ms later. Page n is pageRows(n);
 * the click past the last page shows page 1 again when wrap is set, else reports no next.
 */
function halfRendered(pageRows: (n: number) => Row[], last: number, first: number, lag: number, wrap = false) {
  let page = 1;
  let at = 0;
  vi.stubGlobal("chrome", {
    scripting: { executeScript: async () => [] },
    tabs: {
      get: async () => ({ url: `https://shop.test/?page=${page}`, status: "complete" }),
      sendMessage: async (_: number, msg: { cmd: string }) => {
        if (msg.cmd !== "click") return {};
        if (page >= last && !wrap) return { ok: false };
        page = page >= last ? 1 : page + 1;
        at = Date.now();
        return { ok: true };
      },
    },
  });
  return async (): Promise<Row[]> => (Date.now() - at < lag ? pageRows(page).slice(0, first) : pageRows(page));
}

describe("paginate reads a page once it has finished rendering", () => {
  const rowsOf = (n: number, count: number) => Array.from({ length: count }, (_, i) => ({ title: `p${n}-${i}` }));

  it("click_button: a page that renders 2 of its 20 items first gives all 20", async () => {
    const read = halfRendered((n) => rowsOf(n, n === 1 ? 3 : 20), 2, 2, 150);
    const { titles } = await run(read, 2000);
    expect(titles).toEqual([...rowsOf(1, 3), ...rowsOf(2, 20)].map((r) => r.title));
  });

  it("click_button: a Next that wraps to a page 1 rendering one row first emits none of its rows again", async () => {
    const read = halfRendered((n) => rowsOf(n, 3), 2, 1, 100, true);
    const { titles } = await run(read, 300);
    expect(titles).toEqual([...rowsOf(1, 3), ...rowsOf(2, 3)].map((r) => r.title));
  });
});

/** An infinite list: a scroll fetches the next batch, which lands `lag` ms later (a request in flight meanwhile); `batches` in all. */
function feed(batches: number, lag: number) {
  let shown = 1;
  let landsAt = 0;
  const loading = () => Date.now() < landsAt;
  vi.stubGlobal("chrome", {
    scripting: { executeScript: async () => [] },
    tabs: {
      get: async () => ({ url: "https://shop.test/", status: "complete" }),
      sendMessage: async (_: number, msg: { cmd: string }) => {
        if (msg.cmd === "scrollBottom" && !loading() && shown < batches) {
          shown++;
          landsAt = Date.now() + lag;
        }
        if (msg.cmd === "netIdle") return { pending: loading() ? 1 : 0, idleMs: loading() ? 0 : Date.now() - landsAt };
        return { ok: true };
      },
    },
  });
  return async (): Promise<Row[]> => {
    const n = loading() ? shown - 1 : shown;
    return Array.from({ length: n }, (_, b) => [0, 1, 2].map((i) => ({ title: `p${b + 1}-${i}` }))).flat();
  };
}

describe("paginate waits for an infinite list's next batch", () => {
  const scroll = async (read: () => Promise<Row[]>, timeoutMs: number) => {
    const rows: Row[] = [];
    const emit = { rows: async (r: Row[]) => void rows.push(...r), progress: () => {} };
    const t = Date.now();
    await paginate(1, { method: "scroll", delays: { contentLoadMs: 20 } }, { concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs }, read, emit as never, new AbortController().signal);
    return { titles: rows.map((r) => r.title), ms: Date.now() - t };
  };

  it("reads a batch whose request is still in flight after the scroll", async () => {
    expect((await scroll(feed(3, 300), 5000)).titles).toEqual(all(3));
  });

  it("ends as soon as the page is quiet after the last batch, not after timeoutMs", async () => {
    const { titles, ms } = await scroll(feed(2, 0), 5000);
    expect(titles).toEqual(all(2));
    expect(ms).toBeLessThan(1000);
  });

  it("gives up on a request that never ends after timeoutMs", async () => {
    const { titles, ms } = await scroll(feed(2, 60_000), 300);
    expect(titles).toEqual(all(1));
    expect(ms).toBeLessThan(2000);
  });
});

/**
 * A list of `pages` where a click moves to the next one: it replaces the rows (navigate) or adds below them (grow: load more).
 * endless: the last page's "next" still answers ok and shows the same page again, like a next link that points at itself.
 * wrap: it answers ok and shows the first page again.
 */
function paged(pages: Row[][], grow = false, endless = false, wrap = false) {
  let page = 0;
  let loads = 0; // every click loads a page, so the URL changes even when the same page comes back
  vi.stubGlobal("chrome", {
    scripting: { executeScript: async () => [] },
    tabs: {
      get: async () => ({ url: `https://shop.test/?page=${page}&load=${loads}`, status: "complete" }),
      sendMessage: async (_: number, msg: { cmd: string }) => {
        if (msg.cmd !== "click") return {};
        loads++;
        if (page + 1 < pages.length) page++;
        else if (wrap) page = 0;
        else if (!endless) return { ok: false };
        return { ok: true };
      },
    },
  });
  return async (): Promise<Row[]> => (grow ? pages.slice(0, page + 1).flat() : pages[page]);
}

/** A client-rendered list: the first read after each click finds nothing yet. */
function rendering(read: () => Promise<Row[]>): () => Promise<Row[]> {
  let at: string | undefined;
  return async () => {
    const url = (await chrome.tabs.get(1)).url!;
    const empty = at !== undefined && url !== at; // a click came since the last read
    at = url;
    return empty ? [] : read();
  };
}

async function collect(read: () => Promise<Row[]>, method: "navigate" | "click_button", identified?: (r: Row, rows: Row[]) => boolean) {
  const rows: Row[] = [];
  const emit = { rows: async (r: Row[]) => void rows.push(...r), progress: () => {} };
  const pagination = { method, next: { candidates: [{ type: "css" as const, value: ".next" }] }, delays: { navigationMs: 0, pageLoadMs: 0, contentLoadMs: 10 } };
  await paginate(1, pagination, { concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs: 150 }, read, emit as never, new AbortController().signal, false, identified);
  return rows;
}

describe("paginate never drops an item that only looks like another", () => {
  const msi = { title: "MSI GL72M 7RDX", price: "$1099" };
  const a = { title: "Acer", price: "$300" };
  const b = { title: "Asus", price: "$400" };
  const c = { title: "Dell", price: "$500" };
  const withLink = (r: Row, id: number): Row => ({ ...r, url: `https://shop.test/p/${id}` });
  const hasLink = (r: Row) => !!r.url;

  it.each(["navigate", "click_button"] as const)("%s: two identical items on one page both come out", async (method) => {
    expect(await collect(paged([[a, a, b]]), method)).toEqual([a, a, b]);
  });

  it("navigate: the same title and price on two pages (no link column) is two rows", async () => {
    expect(await collect(paged([[a, msi], [msi, b]]), "navigate")).toEqual([a, msi, msi, b]);
  });

  it("click_button: rows already read are not read again, a later identical item is a new row", async () => {
    expect(await collect(paged([[a, a, b], [c, a]], true), "click_button")).toEqual([a, a, b, c, a]);
  });

  it("navigate: pages with links that overlap give each linked item once (identical in every cell, link included)", async () => {
    const p1 = [withLink(a, 1), withLink(b, 2)];
    const p2 = [withLink(b, 2), withLink(c, 3)];
    expect(await collect(paged([p1, p2]), "navigate", hasLink)).toEqual([withLink(a, 1), withLink(b, 2), withLink(c, 3)]);
  });

  it("a linked item whose other cells changed, or that has another link, is not a duplicate", async () => {
    const p1 = [withLink(a, 1)];
    const p2 = [withLink({ ...a, price: "$250" }, 1), withLink(a, 2)];
    expect(await collect(paged([p1, p2]), "navigate", hasLink)).toHaveLength(3);
  });

  it("without a link column an overlap is not merged", async () => {
    expect(await collect(paged([[a, b], [b, c]]), "navigate")).toEqual([a, b, b, c]);
  });

  it("navigate: a next link that shows the same page again ends the run", async () => {
    expect(await collect(paged([[a, b], [c, msi]], false, true), "navigate")).toEqual([a, b, c, msi]);
  });

  it.each(["navigate", "click_button"] as const)("%s: a Next on the last page that wraps around to the first ends the run", async (method) => {
    expect(await collect(paged([[a, b], [c, msi]], false, false, true), method)).toEqual([a, b, c, msi]);
  });

  it("navigate: a last page shown again with one row that rotates ends the run", async () => {
    const view = paged([[a, b], [c, msi]], false, true);
    let k = 0;
    const read = async () => {
      const rows = await view();
      return rows[0] === a ? rows : [rows[0], { title: `ad${k++ % 2}` }];
    };
    expect((await collect(read, "navigate")).length).toBeLessThanOrEqual(6);
  });

  it("navigate: a list that renders late, on a last page that links to itself, ends the run", async () => {
    expect(await collect(rendering(paged([[a, b], [c, msi]], false, true)), "navigate")).toEqual([a, b, c, msi]);
  });

  it("click_button: a list that grows and renders empty for a moment does not show its rows again", async () => {
    expect(await collect(rendering(paged([[a, a], [b]], true)), "click_button")).toEqual([a, a, b]);
  });

  it("click_button: a Next that replaces the rows keeps an identical item on the next page, like navigate", async () => {
    expect(await collect(paged([[a, msi], [msi, b]]), "click_button")).toEqual([a, msi, msi, b]);
    expect(await collect(paged([[a, msi], [msi, b]]), "navigate")).toEqual([a, msi, msi, b]);
  });

  it("rows that all link to the same place, or to #, are not identified: an overlap is not merged", async () => {
    const f = (name: string, attr: string) => ({ name, attr, selector: null, type: "text" as const });
    const id = linked([f("title", "text"), f("url", "href")]);
    const shared = (r: Row): Row => ({ ...r, url: "https://shop.test/all" });
    const hash = (r: Row): Row => ({ ...r, url: "https://shop.test/laptops#" });
    expect(await collect(paged([[a, b].map(shared), [b, c].map(shared)]), "navigate", id)).toEqual([a, b, b, c].map(shared));
    expect(await collect(paged([[a, b].map(hash), [b, c].map(hash)]), "navigate", id)).toEqual([a, b, b, c].map(hash));
  });
});

describe("linked", () => {
  const f = (name: string, attr: string) => ({ name, attr, selector: null, type: "text" as const });
  it("a row is identified when a link field has a value; images, text and data fields do not identify", () => {
    const id = linked([f("title", "text"), f("title_url", "href"), f("image", "src"), f("sku", "data-sku")]);
    expect(id({ title: "A", title_url: "https://x.test/a", image: "https://x.test/a.png", sku: "1" })).toBe(true);
    expect(id({ title: "A", title_url: "", image: "https://x.test/a.png", sku: "1" })).toBe(false);
    expect(linked([f("title", "text")])({ title: "A" })).toBe(false);
  });

  it("a link that is # or javascript:, or that every row of the read shares, identifies nothing", () => {
    const id = linked([f("title", "text"), f("url", "href")]);
    const row = (url: string): Row => ({ title: "A", url });
    expect(id(row("#"))).toBe(false);
    expect(id(row("https://shop.test/laptops#"))).toBe(false); // an href="#" arrives made absolute
    expect(id(row("javascript:void(0)"))).toBe(false);
    expect(id(row("https://shop.test/p/1"))).toBe(true);
    const rows = [row("https://shop.test/all"), row("https://shop.test/all")];
    expect(id(rows[0], rows)).toBe(false);
    const mixed = [row("https://shop.test/p/1"), row("https://shop.test/p/2")];
    expect(id(mixed[0], mixed)).toBe(true);
    expect(id(row("https://shop.test/p/1"), [row("https://shop.test/p/1")])).toBe(true); // a one-row read has nothing to compare with
  });
});

describe("timeout_seconds is a page-load timeout: the end-of-list waits stay at 30 s", () => {
  afterEach(() => vi.useRealTimers());
  /** Runs paginate on the fake clock: a list that never shows anything new; returns the fake time it took. */
  async function endless(method: "click_button" | "scroll", timeoutMs: number): Promise<number> {
    vi.useFakeTimers();
    vi.stubGlobal("chrome", {
      scripting: { executeScript: async () => [] },
      tabs: {
        get: async () => ({ url: "https://shop.test/", status: "complete" }),
        // a click that does nothing visible; a page whose request never ends
        sendMessage: async (_: number, msg: { cmd: string }) => (msg.cmd === "netIdle" ? { pending: 1, idleMs: 0 } : { ok: true }),
      },
    });
    const pagination = { method, next: { candidates: [{ type: "css" as const, value: ".next" }] }, delays: { navigationMs: 0, pageLoadMs: 0, contentLoadMs: 100 } };
    const rows: Row[] = [];
    const emit = { rows: async (r: Row[]) => void rows.push(...r), progress: () => {} };
    const t0 = Date.now();
    const done = paginate(1, pagination, { concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs }, async () => [{ title: "same" }], emit as never, new AbortController().signal).then(() => Date.now() - t0);
    await vi.advanceTimersByTimeAsync(400_000);
    return done;
  }

  it.each(["click_button", "scroll"] as const)("%s: with timeout_seconds 120 the list still ends after about 60 s (two misses of 30 s), as with the default", async (method) => {
    const long = await endless(method, 120_000);
    const dflt = await endless(method, 30_000);
    expect(long).toBeLessThanOrEqual(65_000);
    expect(long).toBeGreaterThanOrEqual(55_000);
    expect(Math.abs(long - dflt)).toBeLessThan(2000);
  });

  it("a timeout under 30 s still shortens them", async () => {
    expect(await endless("click_button", 5000)).toBeLessThanOrEqual(15_000);
  });
});


describe("a list that ends at a sign-in wall (Dribbble logged out: one page, then Sign up to continue)", () => {
  /** A page whose list never grows; wall = what the page's sign-in wall check answers. */
  function walled(wall: boolean) {
    const asked: string[] = [];
    vi.stubGlobal("chrome", {
      scripting: { executeScript: async () => [] },
      tabs: {
        get: async () => ({ url: "https://shop.test/", status: "complete" }),
        sendMessage: async (_: number, msg: { cmd: string }) => {
          asked.push(msg.cmd);
          if (msg.cmd === "netIdle") return { pending: 0, idleMs: 1e9 };
          if (msg.cmd === "signInWall") return { wall };
          return msg.cmd === "click" ? { ok: false } : { ok: true };
        },
      },
    });
    return asked;
  }
  const go = (method: "scroll" | "click_button" | "none", maxPages?: number) =>
    paginate(1, { method, maxPages, next: { candidates: [{ type: "css", value: ".next" }] }, delays: { navigationMs: 0, pageLoadMs: 0, contentLoadMs: 5 } }, { concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs: 1000 }, async () => [{ title: "a", url: "https://shop.test/a" }], { rows: async () => {}, progress: () => {} } as never, new AbortController().signal);

  it.each(["scroll", "click_button"] as const)("%s: the list ran out and the page shows the wall: login_required", async (method) => {
    walled(true);
    expect(await go(method)).toBe("login_required");
  });

  it("no wall, or the run stopped for its own reasons (max_pages, no pagination): nothing, and the page is not even asked", async () => {
    walled(false);
    expect(await go("scroll")).toBeUndefined();
    const asked = walled(true);
    expect(await go("scroll", 2)).toBeUndefined(); // max_pages reached: the list did not run out
    expect(await go("none")).toBeUndefined();
    expect(asked).not.toContain("signInWall");
  });
});
