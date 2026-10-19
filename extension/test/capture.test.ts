import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type Row } from "@scraper61/shared";
import { captureRemote, recordNet, runApi } from "../src/sw/capture";

const TAB = 9;
let url = "about:blank";
let next = 1; // the API page the next request loads
const page = (n: number) => ({ url: `https://shop.test/api/items?page=${n}`, method: "GET", status: 200, body: { data: { items: [{ id: n * 10 + 1 }, { id: n * 10 + 2 }] } } });
const registered: chrome.scripting.RegisteredContentScript[] = [];
const unregistered: string[][] = [];
vi.stubGlobal("chrome", {
  scripting: {
    registerContentScripts: vi.fn(async (s: chrome.scripting.RegisteredContentScript[]) => void registered.push(...s)),
    unregisterContentScripts: vi.fn(async (f: { ids: string[] }) => void unregistered.push(f.ids)),
    executeScript: async () => [],
  },
  tabs: {
    create: async () => ({ id: TAB }),
    get: async () => ({ status: "complete", url }),
    update: async (_id: number, p: { url: string }) => {
      url = p.url;
      recordNet(TAB, page(next++)); // the page's first request
      recordNet(TAB + 1, page(99)); // another tab on the same host: ignored
    },
    remove: async () => {},
    sendMessage: async (_id: number, m: { cmd: string }) => {
      if (m.cmd === "scrollBottom") recordNet(TAB, page(next++));
      return m.cmd === "findNext" ? { next: null } : { ok: true };
    },
  },
  storage: { session: { set: async () => {}, remove: async () => {} } },
});

describe("capture", () => {
  beforeEach(() => {
    url = "about:blank";
    next = 1;
    registered.length = 0;
    unregistered.length = 0;
  });

  it("runApi: rows from the matching responses, paged by scrolling; the hook is registered for the host only while it runs", async () => {
    const rows: Row[] = [];
    const emit = { rows: async (r: Row[]) => void rows.push(...r), progress: () => {} };
    const delays = { pageLoadMs: 0, contentLoadMs: 0 };
    await runApi(
      { mode: "api", url: "https://shop.test/spa", api: { urlPattern: "https://shop.test/api/items", itemsPath: "$.data.items" }, pagination: { method: "scroll", maxPages: 3, delays }, options: DEFAULT_OPTIONS },
      emit,
      new AbortController().signal,
    );
    expect(rows.map((r) => r.id)).toEqual(["11", "12", "21", "22", "31", "32"]);
    expect(registered).toEqual([
      expect.objectContaining({ js: ["nethook.js"], matches: ["https://shop.test/*"], runAt: "document_start", world: "MAIN", persistAcrossSessions: false }),
      expect.objectContaining({ js: ["netrelay.js"], matches: ["https://shop.test/*"], runAt: "document_start", persistAcrossSessions: false }),
    ]);
    expect(unregistered).toEqual([registered.map((s) => s.id)]);
  });

  it("captureRemote: the endpoints after the actions", async () => {
    const eps = await captureRemote("https://shop.test/spa", [{ type: "scroll" }]);
    expect(eps).toEqual([expect.objectContaining({ url_pattern: "https://shop.test/api/items", count: 2, items_path: "$.data.items", item_count: 2 })]);
  });

  it("refuses non-http(s) pages before registering anything", async () => {
    await expect(captureRemote("file:///etc/passwd", [])).rejects.toThrow(/http/);
    expect(registered).toEqual([]);
  });
});
