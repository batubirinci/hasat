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
    expect(jsonRows({ data: [], meta: {} }, { itemsPath: "$.items" }, base)).toEqual([{ _source_url: "u", _status: "empty", _warning: 'no array of objects or object at $.items — top-level keys: data, meta (items_path "$" makes the response object one row)' }]);
  });
});

describe("jsonRows: an object at items_path is one row", () => {
  const base = { _source_url: "u" };
  const github = { id: 7, name: "v1", author: { login: "ann" }, assets: [{ name: "a.zip", size: 1 }, { name: "b.zip", size: 2 }] };
  it('items_path "$" makes the response object one row (a GitHub release though it has an array of objects); fields are relative to it', () => {
    expect(jsonRows(github, {}, base)).toEqual([{ _source_url: "u", name: "a.zip", size: 1 }, { _source_url: "u", name: "b.zip", size: 2 }]); // unset: the largest array, as before
    expect(jsonRows(github, { itemsPath: "$" }, base)).toEqual([{ _source_url: "u", id: 7, name: "v1", "author.login": "ann", assets: '[{"name":"a.zip","size":1},{"name":"b.zip","size":2}]' }]);
    expect(jsonRows(github, { itemsPath: "$", fields: [{ name: "tag", path: "$.name" }, { name: "n_assets", path: "$.assets[1].size" }] }, base)).toEqual([{ _source_url: "u", tag: "v1", n_assets: 2 }]);
  });
  it("USGS-like: a count nested in metadata, read with items_path $ and a field", () => {
    const usgs = { metadata: { count: 139 }, features: [{ id: "a" }, { id: "b" }] };
    expect(jsonRows(usgs, { itemsPath: "$", fields: [{ name: "count", path: "$.metadata.count" }] }, base)).toEqual([{ _source_url: "u", count: 139 }]);
  });
  it("a nested object is one row too ($.message), the filter applies to it, and an array still gives its items", () => {
    const crossref = { status: "ok", message: { "total-results": 9, items: [{ DOI: "x" }] } };
    expect(jsonRows(crossref, { itemsPath: "$.message", fields: [{ name: "n", path: "$['total-results']" }] }, base)).toEqual([{ _source_url: "u", n: 9 }]);
    expect(jsonRows(crossref, { itemsPath: "$.message", filter: "$['total-results'] > 10" }, base)).toEqual([{ _source_url: "u", _status: "empty", _warning: "filter $['total-results'] > 10 did not keep the object at $.message" }]);
    expect(jsonRows(crossref, { itemsPath: "$.message.items" }, base)).toEqual([{ _source_url: "u", DOI: "x" }]);
  });
  it("World Bank [meta, rows]: $[1] is the rows; the empty row remains for a path that resolves to nothing or a scalar", () => {
    const wb = [{ page: 1, total: 2 }, [{ country: "TR", value: 1 }, { country: "DE", value: 2 }]];
    expect(jsonRows(wb, { itemsPath: "$[1]" }, base)).toEqual([{ _source_url: "u", country: "TR", value: 1 }, { _source_url: "u", country: "DE", value: 2 }]);
    expect(jsonRows(wb, { itemsPath: "$[0]" }, base)).toEqual([{ _source_url: "u", page: 1, total: 2 }]); // the meta is an object: one row
    expect(jsonRows({ a: { b: 1 } }, { itemsPath: "$.a.b" }, base)[0]).toMatchObject({ _status: "empty", _warning: expect.stringContaining('items_path "$" makes the response object one row') });
    expect(jsonRows({ a: 1 }, { itemsPath: "$.nope" }, base)[0]._status).toBe("empty");
  });
  it("a top-level [] is 0 items, not 'at undefined'", () => {
    expect(jsonRows([], {}, base)).toEqual([{ _source_url: "u", _status: "empty", _warning: "0 items at $" }]);
  });
});

describe("jsonRows: a response with nothing to keep is one empty row", () => {
  const base = { _source_url: "u" };
  it("an empty object is nothing to keep too: a shape that drifted from {data: [...]} to {data: {}} shows, an object with keys is still a row", () => {
    expect(jsonRows({}, { itemsPath: "$" }, base)).toEqual([{ _source_url: "u", _status: "empty", _warning: "the object at $ is empty" }]);
    expect(jsonRows({ data: {} }, { itemsPath: "$.data", fields: [{ name: "x", path: "$.x" }] }, base)).toEqual([{ _source_url: "u", _status: "empty", _warning: "the object at $.data is empty" }]);
    expect(jsonRows({}, {}, base)).toEqual([{ _source_url: "u", _status: "empty", _warning: "the response is an empty object" }]);
    expect(jsonRows({ data: { error: "nf" } }, { itemsPath: "$.data" }, base)).toEqual([{ _source_url: "u", error: "nf" }]);
  });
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
    expect(rows[2]).toEqual({ _source_url: "https://a.test/bad", _status: "http_error", _error: 'HTTP 400: {"error":"permaslug is required"}', _http_status: 400 });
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
    expect(rows[1]._error).toBe("not JSON, CSV or XML (text/html) — use mode text or details");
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

  it("accept lists JSON first, then CSV and XML", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => (seen.push(String((init.headers as Record<string, string>).accept)), json({ data: [{ a: 1 }] })));
    await run(job([{ url: "https://a.test/1" }]));
    expect(seen).toEqual(["application/json, text/csv;q=0.9, application/xml;q=0.8, text/xml;q=0.8, application/rss+xml;q=0.8, application/atom+xml;q=0.8"]);
    expect(seen[0]).not.toContain("*/*"); // */* made GitHub and Discourse answer HTML where Accept: application/json gets JSON
  });

  it("a CSV download (FRED) is read like JSON: rows of text, items_path / fields / filter work on them", async () => {
    const csv = "observation_date,DGS10\r\n2024-01-02,3.95\r\n2024-01-03,.\r\n2024-01-04,4.01\r\n";
    vi.stubGlobal("fetch", async () => new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8" } }));
    const u = "https://fred.test/graph/fredgraph.csv?id=DGS10";
    expect(await run(job([{ url: u }]))).toEqual([
      { _source_url: u, observation_date: "2024-01-02", DGS10: "3.95" },
      { _source_url: u, observation_date: "2024-01-03", DGS10: "." },
      { _source_url: u, observation_date: "2024-01-04", DGS10: "4.01" },
    ]);
    expect(await run(job([{ url: u }], { filter: "$.DGS10 != '.'", fields: [{ name: "d", path: "$.observation_date" }, { name: "rate", path: "$.DGS10" }] }))).toEqual([
      { _source_url: u, d: "2024-01-02", rate: "3.95" },
      { _source_url: u, d: "2024-01-04", rate: "4.01" },
    ]);
    expect(await run(job([{ url: u }], { filter: "$.DGS10 > 4" }))).toEqual([{ _source_url: u, observation_date: "2024-01-04", DGS10: "4.01" }]); // text that is a number compares as one
  });

  it("a CSV served as text/plain is read by the .csv / .tsv at the end of the path; a TSV splits on tabs; a header only is an empty row", async () => {
    vi.stubGlobal("fetch", async (u: string) => new Response(u.endsWith(".tsv") ? "a\tb\n1\t2\n" : u.endsWith("head.csv") ? "a,b\n" : "a,b\n1,2\n", { headers: { "content-type": "text/plain" } }));
    const rows = await run(job([{ url: "https://a.test/x.csv?dl=1" }, { url: "https://a.test/x.tsv" }, { url: "https://a.test/head.csv" }]));
    expect(rows).toEqual([
      { _source_url: "https://a.test/x.csv?dl=1", a: "1", b: "2" },
      { _source_url: "https://a.test/x.tsv", a: "1", b: "2" },
      { _source_url: "https://a.test/head.csv", _status: "empty", _warning: "0 items at $" },
    ]);
  });

  const RSS = `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>T</title>
    <item><title><![CDATA[One & Two]]></title><link>https://a.test/1?a=1&amp;b=2</link><media:thumbnail url="https://a.test/1.jpg"/></item>
    <item><title>Three &amp;amp; Four</title><link>https://a.test/2</link></item></channel></rss>`;
  const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>A</title><link href="https://a.test/a" rel="alternate"/></entry><entry><title>B</title><link href="https://a.test/b" rel="alternate"/></entry></feed>`;

  it("RSS and Atom are read like JSON: the largest list is the items, @attributes and prefixed names are columns", async () => {
    vi.stubGlobal("fetch", async (u: string) => (u.endsWith("rss") ? new Response(RSS, { headers: { "content-type": "application/rss+xml; charset=utf-8" } }) : new Response(ATOM, { headers: { "content-type": "application/atom+xml" } })));
    const rows = await run(job([{ url: "https://a.test/rss" }, { url: "https://a.test/atom" }]));
    expect(rows).toEqual([
      { _source_url: "https://a.test/rss", title: "One & Two", link: "https://a.test/1?a=1&b=2", "media:thumbnail.@url": "https://a.test/1.jpg" },
      { _source_url: "https://a.test/rss", title: "Three &amp; Four", link: "https://a.test/2" },
      { _source_url: "https://a.test/atom", title: "A", "link.@href": "https://a.test/a", "link.@rel": "alternate" },
      { _source_url: "https://a.test/atom", title: "B", "link.@href": "https://a.test/b", "link.@rel": "alternate" },
    ]);
    const picked = await run(job([{ url: "https://a.test/rss" }], { itemsPath: "$.rss.channel.item", fields: [{ name: "t", path: "$.title" }, { name: "img", path: "$['media:thumbnail']['@url']" }] }));
    expect(picked.map((r) => [r.t, r.img])).toEqual([["One & Two", "https://a.test/1.jpg"], ["Three &amp; Four", null]]);
    expect((await run(job([{ url: "https://a.test/rss" }], { itemsPath: "$.rss.channel", fields: [{ name: "t", path: "$.title" }] })))[0].t).toBe("T"); // an object at items_path is one row
  });

  it("XML is told by the body when the content type says text: <?xml, <rss, <feed", async () => {
    vi.stubGlobal("fetch", async (u: string) => new Response(u.endsWith("1") ? `\n<?xml version="1.0"?>${ATOM}` : ATOM.replace("<feed", "<rss").replace("</feed>", "</rss>"), { headers: { "content-type": "text/plain" } }));
    const rows = await run(job([{ url: "https://a.test/1" }, { url: "https://a.test/2" }]));
    expect(rows.map((r) => r.title)).toEqual(["A", "B", "A", "B"]);
  });

  it("malformed XML is one unsupported_format row naming the offset, never a throw; XHTML and SVG are not XML data", async () => {
    vi.stubGlobal("fetch", async (u: string) => {
      if (u.endsWith("svg")) return new Response("<svg><g></svg>", { headers: { "content-type": "image/svg+xml" } });
      if (u.endsWith("xhtml")) return new Response("<html><br></html>", { headers: { "content-type": "application/xhtml+xml" } });
      return new Response("<rss><channel><item></channel></rss>", { headers: { "content-type": "application/xml" } });
    });
    const rows = await run(job([{ url: "https://a.test/bad" }, { url: "https://a.test/svg" }, { url: "https://a.test/xhtml" }]));
    expect(rows[0]).toEqual({ _source_url: "https://a.test/bad", _status: "unsupported_format", _error: "malformed XML at offset 20", _http_status: 200 });
    expect(rows[1]._error).toBe("not JSON, CSV or XML (image/svg+xml) — use mode text or details");
    expect(rows[2]._error).toBe("not JSON, CSV or XML (application/xhtml+xml) — use mode text or details");
  });
});
