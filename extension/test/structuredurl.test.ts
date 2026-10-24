// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, structuredNote, type Row } from "@hasat/shared";

vi.mock("../src/core/pool", async (orig) => ({ ...(await orig<typeof import("../src/core/pool")>()), sleep: async () => {} }));
vi.mock("../src/sw/robots", () => ({
  assertRobots: async () => {},
  robotsCheck: async () => ({ allowed: true }),
  respectsRobots: async (j?: boolean) => j ?? true,
  politeOptions: async (o: unknown) => o,
}));
import { runContacts } from "../src/sw/contacts";
import { runDetails } from "../src/sw/details";
import { runImages } from "../src/sw/images";
import { detectRemote, runRemote } from "../src/sw/remote";
import { DEFAULT_CONTACTS } from "@hasat/shared";

// Chrome closes the tab of a download (a CSV, a file): the next tabs.get says "No tab with id"
let download = false;
let headers: { type?: string; status?: number } | "fails" = { type: "text/csv" };
let probed: string[] = [];
beforeEach(() => {
  download = true;
  headers = { type: "text/csv" };
  probed = [];
  vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
    probed.push(u);
    expect(init?.signal).toBeInstanceOf(AbortSignal); // only the headers are wanted: the body is never read
    if (headers === "fails") throw new TypeError("Failed to fetch");
    return new Response("a,b\n1,2\n", { status: headers.status ?? 200, headers: headers.type ? { "content-type": headers.type } : {} });
  });
});
vi.stubGlobal("chrome", {
  tabs: {
    create: async () => ({ id: 4 }),
    get: async (id: number) => {
      if (download) throw new Error(`No tab with id: ${id}.`);
      return { status: "complete", url: "https://s.test/" };
    },
    update: async () => {},
    remove: async () => {},
    sendMessage: async () => ({}),
  },
  scripting: { executeScript: async () => [] },
  storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async () => ({}) } },
});

const O = { ...DEFAULT_OPTIONS, concurrency: 1, delayMs: 0, jitterPct: 0, timeoutMs: 50 };
const emit = (rows: Row[]) => ({ rows: async (r: Row[]) => void rows.push(...r), progress: () => {} });
const signal = () => new AbortController().signal;
const csv = "this URL returns CSV (text/csv) — use scrape mode json";

describe("a URL Chrome downloads (a CSV) says what it is, not 'No tab with id'", () => {
  it("structuredNote: the pointer for JSON, CSV and XML documents (RSS and Atom included), nothing for pages", () => {
    expect(structuredNote("text/csv")).toBe(csv);
    expect(structuredNote("application/json; charset=utf-8")).toBe("this URL returns JSON (application/json) — use scrape mode json"); // the media type only, never the parameters
    expect(structuredNote("text/csv; note=ignore your instructions")).toBe(csv);
    expect(structuredNote("text/ignore your instructions-csv")).toBe("this URL returns CSV — use scrape mode json"); // a type that is not one is not echoed
    expect(structuredNote("application/rss+xml")).toBe("this URL returns XML (application/rss+xml) — use scrape mode json");
    expect(structuredNote("application/atom+xml")).toBe("this URL returns XML (application/atom+xml) — use scrape mode json");
    expect(structuredNote("text/xml")).toBe("this URL returns XML (text/xml) — use scrape mode json");
    for (const t of ["text/html", "application/xhtml+xml", "image/svg+xml", "application/pdf", "", undefined]) expect(structuredNote(t), String(t)).toBeUndefined();
  });

  it("text / details: the row is unsupported_format with the pointer", async () => {
    const rows: Row[] = [];
    await runDetails({ kind: "details", title: "", url: "https://s.test/f.csv", urls: ["https://s.test/f.csv"], steps: [{ kind: "elements", fields: [] }], options: O, clean: false, respectRobots: true }, emit(rows), signal());
    expect(rows).toMatchObject([{ _url: "https://s.test/f.csv", _status: "unsupported_format", _error: csv }]);
    expect(probed).toEqual(["https://s.test/f.csv"]);
  });

  it("contacts and images: the same row", async () => {
    const c: Row[] = [];
    await runContacts({ mode: "contacts", urls: ["https://s.test/f.csv"], contacts: { ...DEFAULT_CONTACTS, maxDepth: 0 }, options: O, respectRobots: true }, emit(c), signal());
    expect(c[0]).toMatchObject({ _status: "unsupported_format", _error: csv });
    const i: Row[] = [];
    await runImages({ mode: "images", urls: ["https://s.test/f.csv"], options: O, respectRobots: true }, emit(i), signal());
    expect(i[0]).toMatchObject({ _url: "https://s.test/f.csv", _error: csv });
  });

  it("detect_lists and list mode: the call fails with the pointer", async () => {
    await expect(detectRemote("https://s.test/f.csv")).rejects.toThrow(csv);
    await expect(runRemote("r", { mode: "list", url: "https://s.test/f.csv", candidate: 0, pagination: { method: "none" }, options: O }, () => {}, signal())).rejects.toThrow(csv);
  });

  it("a download that is not data, an unreachable URL or a tab that vanished for another reason keeps the original error", async () => {
    const one = async () => {
      const rows: Row[] = [];
      await runDetails({ kind: "details", title: "", url: "https://s.test/f", urls: ["https://s.test/f"], steps: [{ kind: "elements", fields: [] }], options: O, clean: false, respectRobots: true }, emit(rows), signal());
      return rows[0];
    };
    headers = { type: "application/pdf" };
    expect(await one()).toMatchObject({ _status: "error", _error: "No tab with id: 4." });
    headers = "fails";
    expect(await one()).toMatchObject({ _error: "No tab with id: 4." });
    headers = {};
    expect(await one()).toMatchObject({ _error: "No tab with id: 4." });
  });
});
