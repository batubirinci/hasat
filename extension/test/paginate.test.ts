import { afterEach, describe, expect, it, vi } from "vitest";
import type { Row } from "@hasat/shared";
import { paginate } from "../src/sw/list";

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
