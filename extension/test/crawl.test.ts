import { describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type Row } from "@hasat/shared";
import { DESTRUCTIVE, runCrawl } from "../src/sw/crawl";
import { send } from "../src/sw/tabs";

// robots.txt is its own test (robotsfetch.test.ts): here every page is allowed, without a network fetch
vi.mock("../src/sw/robots", () => ({
  assertRobots: async () => {},
  robotsCheck: async () => ({ allowed: true }),
  respectsRobots: async (j?: boolean) => j ?? true,
  politeOptions: async (o: unknown) => o,
}));

const B = "https://s.test";
const site: Record<string, string[]> = {
  [`${B}/`]: [`${B}/a`, `${B}/b#top`, `${B}/a`, "https://other.test/x", "mailto:x@s.test", `${B}/logo.png`],
  [`${B}/a`]: [`${B}/a/1`, `${B}/a/2`, `${B}/`],
  [`${B}/b`]: [`${B}/b/1`],
  [`${B}/a/1`]: [`${B}/deep`],
  [`${B}/acct`]: [`${B}/logout`, `${B}/settings?action=delete-account`, `${B}/sign-out/x`, `${B}/orders`],
  ["https://www.s.test/"]: ["https://www.s.test/p/1", `${B}/a`],
};
const redirects: Record<string, string> = { "https://s.test/r": "https://www.s.test/" };
let url = "";
const opened: string[] = [];
vi.stubGlobal("chrome", {
  tabs: {
    create: async (p: { url: string }) => ((url = redirects[p.url] ?? p.url), opened.push(p.url), { id: 3 }),
    get: async () => ({ status: "complete", url }),
    update: async (_id: number, p: { url: string }) => void ((url = p.url), opened.push(p.url)),
    remove: async () => {},
    sendMessage: async (tabId: number) => {
      if (tabId === 9) return new Promise(() => {}); // a page that never answers
      if (url.endsWith("/down")) throw new Error("Could not establish connection");
      return { links: site[url] ?? [] };
    },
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

  it("max counts the URLs that match pattern", async () => {
    expect((await crawl({ depth: 2, max: 2, pattern: "/\\d+$" })).map((r) => r.url)).toEqual([`${B}/a/1`, `${B}/a/2`]);
  });

  it("a start that redirects to another host crawls that host", async () => {
    expect((await crawl({ url: `${B}/r` })).map((r) => r.url)).toEqual(["https://www.s.test/p/1"]);
  });

  it("lists logout/delete-like links but never opens them", async () => {
    expect((await crawl({ url: `${B}/acct`, depth: 2 })).map((r) => r.url)).toEqual([`${B}/logout`, `${B}/settings?action=delete-account`, `${B}/sign-out/x`, `${B}/orders`]);
    expect(opened).toEqual([`${B}/acct`, `${B}/orders`]);
  });

  it("fails when the start page cannot be loaded", async () => {
    await expect(crawl({ url: `${B}/down` })).rejects.toThrow(/could not load https:\/\/s\.test\/down/);
  });
});

describe("DESTRUCTIVE / send", () => {
  it("blocks logout, unsubscribe, opt-out, deactivate, revoke and disconnect links, not ordinary ones", () => {
    const bad = ["/logout", "/sign-off", "/signoff", "/unsub?id=1", "/newsletter/unsubscribe", "/opt-out", "/optout", "/account/deactivate", "/tokens/revoke", "/apps/disconnect", "/x?action=delete"];
    const ok = ["/subscribe", "/newsletter/subscribe", "/options", "/activate", "/connect", "/sign-up", "/signin", "/orders", "/about"];
    expect(bad.filter((p) => !DESTRUCTIVE.test(p))).toEqual([]);
    expect(ok.filter((p) => DESTRUCTIVE.test(p))).toEqual([]);
  });

  it("send gives up on a page that never answers", async () => {
    await expect(send(9, { cmd: "links" }, 20)).rejects.toThrow(/did not answer "links"/);
  });
});
