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
