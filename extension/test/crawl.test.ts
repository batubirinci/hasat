import { describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type Row } from "@scraper61/shared";
import { runCrawl } from "../src/sw/crawl";

const B = "https://s.test";
const site: Record<string, string[]> = {
  [`${B}/`]: [`${B}/a`, `${B}/b#top`, `${B}/a`, "https://other.test/x", "mailto:x@s.test", `${B}/logo.png`],
  [`${B}/a`]: [`${B}/a/1`, `${B}/a/2`, `${B}/`],
  [`${B}/b`]: [`${B}/b/1`],
  [`${B}/a/1`]: [`${B}/deep`],
};
let url = "";
const opened: string[] = [];
vi.stubGlobal("chrome", {
  tabs: {
    create: async (p: { url: string }) => ((url = p.url), opened.push(p.url), { id: 3 }),
    get: async () => ({ status: "complete", url }),
    update: async (_id: number, p: { url: string }) => void ((url = p.url), opened.push(p.url)),
    remove: async () => {},
    sendMessage: async () => ({ links: site[url] ?? [] }),
  },
  scripting: { executeScript: async () => [] },
  storage: { session: { set: async () => {}, remove: async () => {} } },
});

async function crawl(extra: object): Promise<Row[]> {
  const rows: Row[] = [];
  opened.length = 0;
  const job = { mode: "crawl" as const, url: `${B}/`, depth: 1, max: 100, options: { ...DEFAULT_OPTIONS, delayMs: 0 }, ...extra };
  await runCrawl(job, { rows: async (r) => void rows.push(...r), progress: () => {} }, new AbortController().signal);
  return rows;
}

describe("runCrawl", () => {
  it("depth 1: the start page's same-origin links, once each, without hashes", async () => {
    expect((await crawl({})).map((r) => r.url)).toEqual([`${B}/a`, `${B}/b`, `${B}/logo.png`]);
    expect(opened).toEqual([`${B}/`]);
  });

  it("depth 2 opens those pages (not assets) and filters by pattern", async () => {
    expect(await crawl({ depth: 2, pattern: "/\\d+$" })).toEqual([
      { url: `${B}/a/1`, depth: "2" },
      { url: `${B}/a/2`, depth: "2" },
      { url: `${B}/b/1`, depth: "2" },
    ]);
    expect(opened).toEqual([`${B}/`, `${B}/a`, `${B}/b`]);
  });

  it("stops at max", async () => {
    expect(await crawl({ depth: 2, max: 2 })).toHaveLength(2);
    expect(opened).toEqual([`${B}/`]);
  });
});
