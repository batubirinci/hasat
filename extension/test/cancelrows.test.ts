// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, type Row } from "@hasat/shared";
import { clearRobotsCache } from "../src/sw/robots";
import { runContacts } from "../src/sw/contacts";
import { runDetails } from "../src/sw/details";
import { runImages } from "../src/sw/images";

// robots.txt is the real one here: two sites never answer it, one allows everything
const hang = (init: RequestInit) => new Promise<Response>((_, no) => init.signal?.addEventListener("abort", () => no(init.signal?.reason)));
beforeEach(() => {
  clearRobotsCache();
  vi.stubGlobal("fetch", (u: string, init: RequestInit) => (new URL(u).origin === "https://ok.test" ? Promise.resolve(new Response("nope", { status: 404 })) : hang(init)));
  vi.stubGlobal("chrome", {
    tabs: {
      create: async () => ({ id: 1 }),
      get: async () => ({ status: "complete", url: "https://ok.test/" }),
      update: async () => {},
      remove: async () => {},
      sendMessage: async (_: number, m: { cmd: string }) =>
        m.cmd === "pageInfo" ? { httpStatus: 200, contentType: "text/html" } : m.cmd === "extractPage" ? { row: { title: "T" }, pageWords: 9 } : m.cmd === "images" ? { images: [] } : m.cmd === "contacts" ? { emails: [], social: {}, links: [] } : {},
    },
    scripting: { executeScript: async () => [] },
    storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async () => ({}) } },
  });
});

const O = { ...DEFAULT_OPTIONS, concurrency: 3, delayMs: 0, jitterPct: 0, timeoutMs: 1000 };
const urls = ["https://ok.test/a", "https://hang1.test/b", "https://hang2.test/c"];
const emit = (rows: Row[]) => ({ rows: async (r: Row[]) => void rows.push(...r), progress: () => {} });
const stopAt100 = () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 100);
  return ac.signal;
};
const noJunk = (rows: Row[]) => {
  expect(rows.filter((r) => r._error)).toEqual([]); // an aborted check is not a failed page
  expect(rows.map((r) => r._url).filter((u) => String(u).includes("hang"))).toEqual([]);
};

describe("a cancelled run leaves no rows for the pages it did not get to", () => {
  it("details / text: two sites whose robots.txt never answers, cancelled at 100 ms", async () => {
    const rows: Row[] = [];
    await runDetails({ kind: "details", title: "", url: urls[0], urls, steps: [{ kind: "elements", fields: [] }], options: O, clean: false, respectRobots: true }, emit(rows), stopAt100());
    noJunk(rows);
    expect(rows).toMatchObject([{ _url: "https://ok.test/a", _status: "ok" }]);
  });

  it("images", async () => {
    const rows: Row[] = [];
    await runImages({ mode: "images", urls, options: O, respectRobots: true }, emit(rows), stopAt100());
    noJunk(rows);
  });

  it("contacts", async () => {
    const rows: Row[] = [];
    await runContacts({ mode: "contacts", urls, contacts: { ...DEFAULT_CONTACTS, maxDepth: 0 }, options: O, respectRobots: true }, emit(rows), stopAt100());
    noJunk(rows);
    expect(rows).toMatchObject([{ _url: "https://ok.test/a", _status: "ok" }]);
  });

  it("an abort that lands in the Crawl-delay check ends the run with the abort, no row", async () => {
    const rows: Row[] = [];
    const run = runDetails({ kind: "details", title: "", url: urls[1], urls: [urls[1]], steps: [{ kind: "elements", fields: [] }], options: O, clean: false, respectRobots: true }, emit(rows), stopAt100());
    await run.catch(() => {}); // politeOptions does not swallow the abort: the run is cancelled, not failed with a row
    expect(rows).toEqual([]);
  });

  it("a page that failed before the cancel keeps its error row", async () => {
    vi.stubGlobal("fetch", (u: string) => Promise.resolve(new Response("nope", { status: new URL(u).origin === "https://ok.test" ? 404 : 404 })));
    const failing = { ...O, concurrency: 1 };
    (chrome.tabs as { create: unknown }).create = async () => {
      throw new Error("tab refused");
    };
    const rows: Row[] = [];
    await runDetails({ kind: "details", title: "", url: urls[0], urls: [urls[0]], steps: [{ kind: "elements", fields: [] }], options: failing, clean: false, respectRobots: true }, emit(rows), new AbortController().signal);
    expect(rows).toMatchObject([{ _url: urls[0], _error: "tab refused", _status: "error" }]);
  });
});
