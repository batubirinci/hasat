// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, nextStep, failureReason, rowReason, type Row } from "@hasat/shared";

vi.mock("../src/sw/robots", () => ({
  assertRobots: async () => {},
  robotsCheck: async () => ({ allowed: true }),
  respectsRobots: async (j?: boolean) => j ?? true,
  politeOptions: async (o: unknown) => o,
}));

/**
 * A Chrome whose tabs report what real Chrome reports: before a page commits, an update of the page still shown (its title) carries
 * that page as tab.url and the new one as pendingUrl; a URL the server sends from https to http shows up as the tab's url. Updates are
 * delivered by the time the tab reads "complete".
 */
type Listener = (id: number, change: Record<string, unknown>, tab: Record<string, unknown>) => void;
const listeners = new Set<Listener>();
const tabUrl = new Map<number, string>();
const queued = new Map<number, (() => void)[]>();
const opened: string[] = [];
let redirects: Record<string, string> = {};
let nextId = 1;
const go = (id: number, url: string) => {
  opened.push(url);
  const prev = tabUrl.get(id);
  const q = queued.get(id) ?? [];
  if (prev) q.push(() => listeners.forEach((l) => l(id, { title: "still the last page" }, { url: prev, pendingUrl: url, status: "loading" })));
  const to = redirects[url];
  if (to) q.push(() => listeners.forEach((l) => l(id, { url: to, status: "loading" }, { url: to })));
  queued.set(id, q);
  tabUrl.set(id, to ?? url);
};
vi.stubGlobal("chrome", {
  tabs: {
    create: async (p: { url: string }) => {
      const id = nextId++;
      go(id, p.url);
      return { id };
    },
    update: async (id: number, p: { url: string }) => void go(id, p.url),
    get: async (id: number) => {
      for (const f of queued.get(id)?.splice(0) ?? []) f();
      return { status: "complete", url: tabUrl.get(id) };
    },
    remove: async () => {},
    onUpdated: { addListener: (l: Listener) => void listeners.add(l), removeListener: (l: Listener) => void listeners.delete(l) },
    sendMessage: async (id: number, m: { cmd: string }) => {
      if (m.cmd === "pageInfo") return { httpStatus: 200, finalUrl: tabUrl.get(id), pageWords: 300 };
      if (m.cmd === "extractPage") return { row: { name: `content of ${tabUrl.get(id)}` }, pageWords: 300 };
      return {};
    },
  },
  scripting: { executeScript: async () => [] },
  storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async () => ({}) } },
});

import { runDetails } from "../src/sw/details";
import { frameCause, takeDowngrade, watchDowngrade } from "../src/sw/insecure";

const details = async (urls: string[]) => {
  const rows: Row[] = [];
  await runDetails(
    { kind: "details", title: "", url: urls[0], urls, steps: [{ kind: "elements", fields: [] }], options: { ...DEFAULT_OPTIONS, concurrency: 1, delayMs: 0, jitterPct: 0 }, clean: false, respectRobots: true },
    { rows: async (r) => void rows.push(...r), progress: () => {} },
    new AbortController().signal,
  );
  return rows;
};
const einstein = "https://quotes.test/author/Albert-Einstein";

beforeEach(() => {
  opened.length = 0;
  redirects = {};
});

describe("an https to http redirect is opened as http", () => {
  it("an error page names a redirect the fetch can see (Node), and one Chrome hides without guessing where it went", async () => {
    vi.stubGlobal("fetch", async (u: string) => (u === einstein ? new Response(null, { status: 308, headers: { location: `${einstein.replace("https:", "http:")}/` } }) : Response.error()));
    await expect(frameCause(einstein)).resolves.toContain("https to http");
    vi.stubGlobal("fetch", async () => ({ status: 0, type: "opaqueredirect", headers: new Headers() }) as Response);
    const hidden = await frameCause("https://shop.test/account");
    expect(hidden).toBe("https://shop.test/account redirected and the browser hid where");
    expect(nextStep(failureReason(hidden), { text: hidden })).not.toMatch(/https to http/);
    // no other test fetches: a page's own load is the tab's, and a fetch would be a second request to the site
    vi.stubGlobal("fetch", async (u: string) => expect.unreachable(`fetched ${u}`));
  });

  it("a details page the browser was sent to http for is opened there and carries _note insecure_redirect; the row's url stays the one asked for", async () => {
    redirects = { [einstein]: "http://quotes.test/author/Albert-Einstein/" };
    const rows = await details([einstein]);
    expect(opened).toContain("http://quotes.test/author/Albert-Einstein/");
    expect(rows[0]).toMatchObject({ _url: einstein, _note: "insecure_redirect", _status: "ok" });
  });

  it("in a lane the note is each page's: a plain page after a downgrade has none, and a later downgrade is opened as http too", async () => {
    const [a, b, c] = ["https://quotes.test/author/A", "https://quotes.test/plain", "https://quotes.test/author/C"];
    redirects = { [a]: "http://quotes.test/author/A/", [c]: "http://quotes.test/author/C/" };
    const rows = await details([a, b, c]);
    expect(rows.map((r) => [r._url, r._note ?? "", r.name])).toEqual([
      [a, "insecure_redirect", "content of http://quotes.test/author/A/"],
      [b, "", `content of ${b}`],
      [c, "insecure_redirect", "content of http://quotes.test/author/C/"],
    ]);
  });

  it("the http page a lane showed before is never taken for the next page's redirect", async () => {
    const rows = await details(["http://old.test/a", "https://new.test/b"]);
    expect(rows[1]).toMatchObject({ _url: "https://new.test/b", name: "content of https://new.test/b" });
    expect(rows[1]._note).toBeUndefined();
    expect(opened).toEqual(["http://old.test/a", "https://new.test/b"]);
  });

  it("one watch per tab: a tab navigated again (a crawl) keeps no listener of the page before", () => {
    for (let i = 0; i < 3; i++) watchDowngrade(9, `https://crawl.test/${i}`);
    expect(listeners.size).toBe(1);
    expect(takeDowngrade(9)).toBeUndefined();
    expect(listeners.size).toBe(0);
  });
});

describe("an error page Chrome showed instead of the page", () => {
  it("a details page that is an empty 404 is http_error and not_found, as assertOk's 404 is: its error says the status, then the URL", async () => {
    const gone = "https://quotes.test/author/Gone";
    vi.spyOn(chrome.scripting, "executeScript").mockRejectedValueOnce(new Error("Frame with ID 0 is showing error page"));
    vi.stubGlobal("fetch", async (u: string) => (u === gone ? new Response(null, { status: 404 }) : expect.unreachable(`fetched ${u}`)));
    const [row] = await details([gone]);
    expect(row).toMatchObject({ _url: gone, _error: `HTTP 404: ${gone}`, _status: "http_error" });
    expect(rowReason(row)?._reason).toBe("not_found");
  });

  it("the same 404 behind a redirect Chrome hides (a trailing slash): followed once, it is said where it led; a target that answers keeps the redirect hidden", async () => {
    const asked = "https://quotes.test/author/Moved";
    const final = `${asked}/`;
    redirects = { [asked]: final };
    let target = () => ({ status: 404, url: final, headers: new Headers() }) as Response;
    // Chrome's fetch: a redirect: "manual" answer is opaque, a followed one ends where the tab did
    vi.stubGlobal("fetch", async (u: string, init?: RequestInit) =>
      u !== asked ? expect.unreachable(`fetched ${u}`) : init?.redirect === "manual" ? ({ status: 0, type: "opaqueredirect", headers: new Headers() } as Response) : target(),
    );
    vi.spyOn(chrome.scripting, "executeScript").mockRejectedValueOnce(new Error("Frame with ID 0 is showing error page"));
    const [row] = await details([asked]);
    expect(row).toMatchObject({ _url: asked, _error: `HTTP 404: ${final}`, _status: "http_error" });
    expect(rowReason(row)).toEqual({ _reason: "not_found", _next: "the page the error names does not exist (HTTP 404): check it" });
    target = () => ({ status: 200, url: final, headers: new Headers() }) as Response;
    await expect(frameCause(asked)).resolves.toBe(`${asked} redirected and the browser hid where`);
    target = () => Promise.reject(new TypeError("Failed to fetch")) as never; // a loop or a dead host
    await expect(frameCause(asked)).resolves.toBe(`${asked} redirected and the browser hid where`);
  });
});
