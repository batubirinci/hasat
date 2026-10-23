// @vitest-environment node
// node, not jsdom: runJson needs AbortSignal.any, which jsdom lacks (Chrome has it since 116)
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type RemoteJob, type Row } from "@hasat/shared";
import { jsonRows, runJson } from "../src/sw/json";

const robots = { allowed: true };
vi.mock("../src/sw/robots", () => ({
  robotsCheck: async () => (robots.allowed ? { allowed: true } : { allowed: false, reason: "robots.txt disallows /s (Disallow: /s)" }),
  respectsRobots: async (j?: boolean) => j ?? true,
  politeOptions: async (o: unknown) => o,
}));

const json = (v: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json", ...headers } });
type Job = Extract<RemoteJob, { mode: "json" }>;
const job = (requests: Job["requests"], over: Partial<Job["json"]> = {}): Job => ({ mode: "json", requests, json: { retries: 2, ...over }, options: { ...DEFAULT_OPTIONS, delayMs: 0, concurrency: 4 } });
async function run(j: Job) {
  const rows: Row[] = [];
  await runJson(j, { rows: async (r, start) => void rows.splice(start, r.length, ...r), progress: () => {} }, new AbortController().signal);
  return rows;
}
afterEach(() => vi.unstubAllGlobals());

describe("jsonRows", () => {
  it("the items at items_path, else the largest array of objects, else the object itself; a missing path names the keys", () => {
    const base = { _source_url: "u" };
    expect(jsonRows({ data: [{ a: 1 }, { a: 2 }] }, { itemsPath: "$.data" }, base)).toEqual([{ _source_url: "u", a: 1 }, { _source_url: "u", a: 2 }]);
    expect(jsonRows({ meta: {}, data: { items: [{ a: 1 }] } }, {}, base)).toEqual([{ _source_url: "u", a: 1 }]);
    expect(jsonRows({ total: 3, name: "x" }, {}, base)).toEqual([{ _source_url: "u", total: 3, name: "x" }]);
    expect(jsonRows({ data: [], meta: {} }, { itemsPath: "$.items" }, base)).toEqual([{ _source_url: "u", _status: "empty", _warning: "no array of objects at $.items — top-level keys: data, meta" }]);
  });
});

describe("jsonRows: a response with nothing to keep is one empty row", () => {
  const base = { _source_url: "u" };
  it("0 items, a filter that kept none, a list of no objects; an object with a scalar and an empty list stays a row", () => {
    expect(jsonRows({ data: [] }, {}, base)).toEqual([{ _source_url: "u", _status: "empty", _warning: "0 items at $.data" }]);
    expect(jsonRows({ data: [{ t: "a" }] }, { filter: "$.t == 'b'" }, base)).toEqual([{ _source_url: "u", _status: "empty", _warning: "filter $.t == 'b' kept none of the 1 items at $.data" }]);
    expect(jsonRows({ data: ["a"] }, { itemsPath: "$.data" }, base)[0]._warning).toBe("no objects among the 1 items at $.data");
    expect(jsonRows({ total: 0, tags: [] }, {}, base)).toEqual([{ _source_url: "u", total: 0, tags: "[]" }]);
  });
  it("an id-keyed map stays one JSON cell: a column per provider id would be hundreds of columns", () => {
    expect(jsonRows({ data: [{ x: "d1", y: { "8f2c1e9a-1b2c-4d3e-9f00-123456789abc": 81.5 }, p: { a: 1 } }] }, {}, base)).toEqual([{ _source_url: "u", x: "d1", y: '{"8f2c1e9a-1b2c-4d3e-9f00-123456789abc":81.5}', "p.a": 1 }]);
  });
});

describe("jsonRows fields and filter", () => {
  it("filter keeps the items that pass; fields pick typed columns by path", () => {
    const body = { data: [{ slug: "a", model_type: "llm", ev: { i: 60.5 } }, { slug: "b", model_type: "image", ev: { i: 1 } }] };
    expect(jsonRows(body, { itemsPath: "$.data", filter: "$.model_type == 'llm'", fields: [{ name: "slug", path: "$.slug" }, { name: "intel", path: "$.ev.i" }] }, { _source_url: "u" })).toEqual([{ _source_url: "u", slug: "a", intel: 60.5 }]);
  });
});

describe("runJson", () => {
  it("items as rows with the template's values and _source_url, in request order though answers come out of order", async () => {
    vi.stubGlobal("fetch", async (u: string) => {
      const slug = new URL(u).searchParams.get("p");
      if (slug === "a") await new Promise((r) => setTimeout(r, 30)); // the first answers last
      return json({ data: { providers: [{ p: `${slug}-0` }, { p: `${slug}-1` }] } });
    });
    const rows = await run(job([{ url: "https://a.test/s?p=a", vars: { slug: "a" } }, { url: "https://a.test/s?p=b", vars: { slug: "b" } }], { itemsPath: "$.data.providers" }));
    expect(rows.map((r) => `${r.slug}:${r.p}`)).toEqual(["a:a-0", "a:a-1", "b:b-0", "b:b-1"]);
    expect(rows[0]._source_url).toBe("https://a.test/s?p=a");
  });

  it("retries 429 (Retry-After) and 5xx; a 4xx is one http_error row with the start of the body", async () => {
    const calls: string[] = [];
    let n = 0;
    vi.stubGlobal("fetch", async (u: string) => {
      calls.push(u);
      if (u.endsWith("throttled") && n++ === 0) return json({ error: "rate limited" }, 429, { "retry-after": "0" });
      if (u.endsWith("flaky") && calls.filter((c) => c === u).length === 1) return new Response("oops", { status: 503 });
      if (u.endsWith("bad")) return json({ error: "permaslug is required" }, 400);
      return json({ data: [{ ok: true }] });
    });
    const rows = await run(job([{ url: "https://a.test/throttled" }, { url: "https://a.test/flaky" }, { url: "https://a.test/bad" }]));
    expect(rows.slice(0, 2).map((r) => r.ok)).toEqual([true, true]);
    expect(rows[2]).toEqual({ _source_url: "https://a.test/bad", _status: "http_error", _error: 'HTTP 400: {"error":"permaslug is required"}', _http_status: "400" });
    expect(calls.filter((c) => c.endsWith("throttled"))).toHaveLength(2);
    expect(calls.filter((c) => c.endsWith("bad"))).toHaveLength(1); // a 4xx other than 429 is not retried
  });

  it("no retries left: 503 is http_error; HTML is unsupported_format; a network error is error", async () => {
    vi.stubGlobal("fetch", async (u: string) => {
      if (u.endsWith("down")) return new Response("down", { status: 503 });
      if (u.endsWith("html")) return new Response("<!doctype html><p>hi", { status: 200, headers: { "content-type": "text/html" } });
      throw new TypeError("Failed to fetch");
    });
    const rows = await run(job([{ url: "https://a.test/down" }, { url: "https://a.test/html" }, { url: "https://a.test/net" }], { retries: 0 }));
    expect(rows.map((r) => r._status)).toEqual(["http_error", "unsupported_format", "error"]);
    expect(rows[1]._error).toMatch(/not JSON \(text\/html\) — use mode text or details/);
    expect(rows[2]._error).toBe("network: Failed to fetch");
  });

  it("a URL robots.txt disallows is a robots_disallowed row, never fetched; respectRobots false fetches it", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => (calls.push(u), json({ data: [{ a: 1 }] })));
    robots.allowed = false;
    try {
      expect(await run(job([{ url: "https://a.test/s" }]))).toEqual([{ _source_url: "https://a.test/s", _status: "robots_disallowed", _error: "robots.txt disallows /s (Disallow: /s) — pass respect_robots: false to take responsibility" }]);
      expect(calls).toEqual([]);
      expect(await run({ ...job([{ url: "https://a.test/s" }]), respectRobots: false })).toEqual([{ _source_url: "https://a.test/s", a: 1 }]);
    } finally {
      robots.allowed = true;
    }
  });

  it("a non-http URL fails the job before any request", async () => {
    await expect(run(job([{ url: "file:///etc/passwd" }]))).rejects.toThrow();
  });

  it("max_items counts rows: one big response is cut, later URLs are not fetched", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => (calls.push(u), json({ data: Array.from({ length: 50 }, (_, i) => ({ i })) })));
    const j = job([{ url: "https://a.test/1" }, { url: "https://a.test/2" }]);
    const rows = await run({ ...j, options: { ...j.options, concurrency: 1, maxItems: 3 } });
    expect(rows.map((r) => r.i)).toEqual([0, 1, 2]);
    expect(calls).toEqual(["https://a.test/1"]);
  });
});
