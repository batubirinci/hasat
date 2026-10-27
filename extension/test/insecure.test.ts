// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type Row } from "@hasat/shared";

const opened: string[] = [];
vi.mock("../src/sw/robots", () => ({
  assertRobots: async () => {},
  robotsCheck: async () => ({ allowed: true }),
  respectsRobots: async (j?: boolean) => j ?? true,
  politeOptions: async (o: unknown) => o,
}));
vi.stubGlobal("chrome", {
  tabs: {
    create: async (p: { url: string }) => (opened.push(p.url), { id: 1 }),
    get: async () => ({ status: "complete", url: opened.at(-1) }),
    update: async (_id: number, p: { url: string }) => void opened.push(p.url),
    remove: async () => {},
    sendMessage: async (_id: number, m: { cmd: string }) => {
      if (m.cmd === "pageInfo") return { httpStatus: 200, finalUrl: opened.at(-1), pageWords: 300 };
      if (m.cmd === "extractPage") return { row: { name: "Albert Einstein" }, pageWords: 300 };
      return {};
    },
  },
  scripting: { executeScript: async () => [] },
  storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async () => ({}) } },
});

import { runDetails } from "../src/sw/details";
import { frameCause, takeDowngrade, urlToOpen, watchDowngrade } from "../src/sw/insecure";

/** The quotes.toscrape author shape: https → 308 → http with a trailing slash. */
const redirect = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  expect(init?.redirect).toBe("manual");
  if (url === "https://quotes.test/author/Albert-Einstein") return new Response(null, { status: 308, headers: { location: "http://quotes.test/author/Albert-Einstein/" } });
  if (url === "http://quotes.test/author/Albert-Einstein/") return new Response("<html>ok</html>", { status: 200 });
  return new Response("missing", { status: 404 });
};

beforeEach(() => {
  opened.length = 0;
  vi.stubGlobal("fetch", redirect);
  delete process.env.HASAT_INSECURE_REDIRECT;
});
afterEach(() => {
  delete process.env.HASAT_INSECURE_REDIRECT;
});

describe("an https to http redirect is opened as http", () => {
  it("an error page names the https to http redirect instead of the frame", async () => {
    await expect(frameCause("https://quotes.test/author/Albert-Einstein")).resolves.toContain("https to http");
  });

  it("follows the chain and names the downgrade", async () => {
    await expect(urlToOpen("https://quotes.test/author/Albert-Einstein")).resolves.toEqual({ url: "http://quotes.test/author/Albert-Einstein/", note: "insecure_redirect" });
  });

  it("stays off when HASAT_INSECURE_REDIRECT=0, so the https URL is opened as asked", async () => {
    process.env.HASAT_INSECURE_REDIRECT = "0";
    await expect(urlToOpen("https://quotes.test/author/Albert-Einstein")).resolves.toEqual({ url: "https://quotes.test/author/Albert-Einstein" });
  });

  it("a tab whose Location fetch hid is still opened on the http URL the browser was sent to", () => {
    const listeners: ((id: number, change: { pendingUrl?: string }, tab: { url?: string }) => void)[] = [];
    (chrome.tabs as { onUpdated?: { addListener: (l: (typeof listeners)[0]) => void; removeListener: (l: (typeof listeners)[0]) => void } }).onUpdated = {
      addListener: (l) => void listeners.push(l),
      removeListener: (l) => void listeners.splice(listeners.indexOf(l), 1),
    };
    watchDowngrade(4, "https://quotes.test/author/Albert-Einstein");
    listeners[0](4, { pendingUrl: "http://quotes.test/author/Albert-Einstein/" }, {});
    expect(takeDowngrade(4)).toBe("http://quotes.test/author/Albert-Einstein/");
    expect(listeners).toEqual([]);
    delete (chrome.tabs as { onUpdated?: unknown }).onUpdated;
  });

  it("a details page opened through the downgrade carries _note insecure_redirect and the row's url stays the one asked for", async () => {
    const rows: Row[] = [];
    await runDetails(
      { kind: "details", title: "", url: "https://quotes.test/author/Albert-Einstein", urls: ["https://quotes.test/author/Albert-Einstein"], steps: [{ kind: "elements", fields: [] }], options: { ...DEFAULT_OPTIONS, concurrency: 1, delayMs: 0, jitterPct: 0 }, clean: false, respectRobots: true },
      { rows: async (r) => void rows.push(...r), progress: () => {} },
      new AbortController().signal,
    );
    expect(opened).toContain("http://quotes.test/author/Albert-Einstein/");
    expect(rows[0]).toMatchObject({ _url: "https://quotes.test/author/Albert-Einstein", _note: "insecure_redirect", name: "Albert Einstein", _status: "ok" });
  });
});
