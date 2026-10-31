// @vitest-environment node
// node, not jsdom: runJson needs AbortSignal.any, which jsdom lacks (Chrome has it since 116)
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type RemoteJob, type Row } from "@hasat/shared";
import { parseXml } from "../src/core/xml";
import { jsonRows, runJson } from "../src/sw/json";

const DOWN = "a.test did not answer (robots.txt: Failed to fetch on 3 tries; https://a.test/: Failed to fetch after 0 s) — the site looks down or blocks this network; if you know it is up, respect_robots: false with robots_reason (the user's permission) lets the page itself try";
const robots = { allowed: true, down: false };
vi.mock("../src/sw/robots", () => ({
  robotsCheck: async () =>
    robots.allowed ? { allowed: true } : robots.down ? { allowed: false, down: true, reason: DOWN } : { allowed: false, reason: "robots.txt disallows /s (Disallow: /s)" },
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

  it("a url_template's {column} value keeps its name: an item field of that name (a series' readings, a scalar list) is <name>_2", () => {
    const base = { value: "s1", _source_url: "https://api.test/series/s1.json" };
    expect(jsonRows([{ date: "2026-10-01", value: 5 }], { itemsPath: "$" }, base)).toEqual([{ value: "s1", _source_url: base._source_url, date: "2026-10-01", value_2: 5 }]);
    expect(jsonRows([7, 8], {}, base)).toEqual([
      { ...base, value_2: 7 },
      { ...base, value_2: 8 },
    ]);
    // equal to the value: the item's own, typed; a json.fields name is the caller's and wins, as it always did
    expect(jsonRows({ id: 7, name: "x" }, { itemsPath: "$" }, { id: "7", _source_url: "u" })).toEqual([{ id: 7, _source_url: "u", name: "x" }]);
    expect(jsonRows({ provider: { slug: "together" } }, { itemsPath: "$", fields: [{ name: "slug", path: "$.provider.slug" }] }, { slug: "lab1/model-1", _source_url: "u" })).toEqual([{ slug: "together", _source_url: "u" }]);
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
    expect(jsonRows({ data: ["a"] }, { itemsPath: "$.data" }, base)).toEqual([{ _source_url: "u", value: "a" }]);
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
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); // the 503 without Retry-After waits 2 s: on a fake clock
    try {
      const pending = run(job([{ url: "https://a.test/throttled" }, { url: "https://a.test/flaky" }, { url: "https://a.test/bad" }]));
      await vi.runAllTimersAsync();
      const rows = await pending;
      expect(rows.slice(0, 2).map((r) => r.ok)).toEqual([true, true]);
      expect(rows[2]).toEqual({ _source_url: "https://a.test/bad", _status: "http_error", _error: 'HTTP 400: {"error":"permaslug is required"}', _http_status: 400 });
      expect(calls.filter((c) => c.endsWith("throttled"))).toHaveLength(2);
      expect(calls.filter((c) => c.endsWith("bad"))).toHaveLength(1); // a 4xx other than 429 is not retried
    } finally {
      vi.useRealTimers();
    }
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
      expect(await run(job([{ url: "https://a.test/s" }]))).toEqual([{ _source_url: "https://a.test/s", _status: "robots_disallowed", _error: "robots.txt disallows /s (Disallow: /s) — pass respect_robots: false with robots_reason (the user's permission) to take responsibility" }]);
      expect(calls).toEqual([]);
      expect(await run({ ...job([{ url: "https://a.test/s" }]), respectRobots: false })).toEqual([{ _source_url: "https://a.test/s", a: 1 }]);
    } finally {
      robots.allowed = true;
    }
  });

  it("a host that answered neither robots.txt nor its root is an error row naming both causes, not robots_disallowed", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => (calls.push(u), json({})));
    Object.assign(robots, { allowed: false, down: true });
    try {
      expect(await run(job([{ url: "https://a.test/s" }]))).toEqual([{ _source_url: "https://a.test/s", _status: "error", _error: DOWN }]);
      expect(calls).toEqual([]);
    } finally {
      Object.assign(robots, { allowed: true, down: false });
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

describe("jsonRows: a scalar or an array at the top says what the response is", () => {
  it("not 'top-level keys: number'", () => {
    const base = { _source_url: "u" };
    expect(jsonRows(42, { itemsPath: "$" }, base)[0]._warning).toBe("no array of objects or object at $ — the response is a number");
    expect(jsonRows("x", {}, base)[0]._warning).toBe("no array of objects at $ — the response is a string");
    expect(jsonRows(null, {}, base)[0]._warning).toBe("no array of objects at $ — the response is null");
  });
});

describe("jsonRows: an array of scalars is one {value} row each", () => {
  const base = { _source_url: "u" };
  it("numbers and strings, at the top or at items_path; a single scalar stays empty", () => {
    expect(jsonRows([1, 2, 3], {}, base)).toEqual([{ _source_url: "u", value: 1 }, { _source_url: "u", value: 2 }, { _source_url: "u", value: 3 }]);
    expect(jsonRows(["a", "b"], {}, base)).toEqual([{ _source_url: "u", value: "a" }, { _source_url: "u", value: "b" }]);
    expect(jsonRows({ data: ["a"] }, { itemsPath: "$.data" }, base)).toEqual([{ _source_url: "u", value: "a" }]);
    expect(jsonRows(42, {}, base)[0]._status).toBe("empty");
  });
});

describe("jsonRows: a feed's items come before the largest-array guess", () => {
  const base = { _source_url: "u" };
  const rss = (channel: string) => parseXml(`<rss><channel><title>T</title>${channel}</channel></rss>`);
  const cats = '<category domain="x">a</category><category domain="y">b</category><category domain="z">c</category>';
  it("three channel <category> with attributes beat two items without it; one item is one row", () => {
    const two = rss(`${cats}<item><title>1</title></item><item><title>2</title></item>`);
    expect(jsonRows(two, {}, base).map((r) => r.title)).toEqual(["1", "2"]);
    expect(jsonRows(rss(`${cats}<item><title>only</title></item>`), {}, base)).toEqual([{ _source_url: "u", title: "only" }]);
    expect(jsonRows(two, { itemsPath: "$.rss.channel.category" }, base)).toHaveLength(3); // items_path still wins
  });
  it("Atom entries and RSS 1.0 (RDF) items", () => {
    const atom = parseXml('<feed><link href="1"/><link href="2"/><link href="3"/><entry><id>a</id></entry><entry><id>b</id></entry></feed>');
    expect(jsonRows(atom, {}, base).map((r) => r.id)).toEqual(["a", "b"]);
    const rdf = parseXml('<rdf:RDF><channel><title>T</title></channel><item><title>1</title></item><item><title>2</title></item></rdf:RDF>');
    expect(jsonRows(rdf, {}, base).map((r) => r.title)).toEqual(["1", "2"]);
  });
});

describe("runJson: charset, delimiter, size ceiling, nesting, what is not data", () => {
  const u = "https://a.test/x";
  const bytes = (...parts: (string | number[])[]) => new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...Buffer.from(p, "latin1")] : p)));
  const answer = (body: BodyInit, contentType: string, headers: Record<string, string> = {}) => vi.stubGlobal("fetch", async () => new Response(body, { headers: { "content-type": contentType, ...headers } }));
  const only = async (url = u, over: Partial<Job["json"]> = {}) => (await run(job([{ url }], over)))[0];

  it("a CSV in ISO-8859-1 or windows-1254 is decoded by the content-type charset; an unknown label falls back to UTF-8", async () => {
    answer(bytes("name\nCaf", [0xe9], "\n"), "text/csv; charset=iso-8859-1");
    expect(await only()).toEqual({ _source_url: u, name: "Café" });
    answer(bytes("name\n", [0xdd, 0xfe, 0xf0], "\n"), 'text/csv; charset="windows-1254"');
    expect(await only()).toEqual({ _source_url: u, name: "İşğ" });
    answer("name\nCafé\n", "text/csv; charset=no-such-charset");
    expect(await only()).toEqual({ _source_url: u, name: "Café" });
    answer("name\nCafé\n", "text/csv");
    expect(await only()).toEqual({ _source_url: u, name: "Café" }); // no charset: UTF-8
  });

  it("an RSS in windows-1254 with no charset in the header is decoded by its XML declaration; the header wins over it", async () => {
    const feed = (enc: string) => bytes(`<?xml version="1.0" encoding="${enc}"?><rss><channel><item><title>`, [0xdd, 0xfe], "</title></item></channel></rss>");
    answer(feed("windows-1254"), "application/rss+xml");
    expect((await only()).title).toBe("İş");
    answer(feed("windows-1254"), "application/rss+xml; charset=iso-8859-1");
    expect((await only()).title).toBe("Ýþ"); // the header said Latin-1: the bytes are read as Latin-1
    answer(feed("utf-8"), "text/xml");
    expect((await only()).title).toBe("��"); // lone high bytes are not UTF-8
  });

  it("JSON is always UTF-8 (a BOM is removed, a charset label is not followed)", async () => {
    answer("﻿" + JSON.stringify({ data: [{ n: "Café" }] }), "application/json; charset=iso-8859-1");
    expect(await only()).toEqual({ _source_url: u, n: "Café" });
  });

  it("a delimiter other than the comma is read from the header line: ; and | (Eurostat, Excel locales), a TSV keeps its quotes", async () => {
    answer("geo;time;value\r\nDE;2020;1,5\r\n", "text/csv");
    expect(await only()).toEqual({ _source_url: u, geo: "DE", time: "2020", value: "1,5" });
    answer("a|b\n1|2\n", "text/plain");
    expect(await only("https://a.test/x.csv")).toEqual({ _source_url: "https://a.test/x.csv", a: "1", b: "2" });
    answer("a,b,c\td\n1,2,3\t4\n", "text/tab-separated-values"); // the type says tab though the header has more commas
    expect(await only()).toEqual({ _source_url: u, "a,b,c": "1,2,3", d: "4" });
    answer("a,b,c\td\n1,2,3\t4\n", "text/plain");
    expect(await only("https://a.test/x.tsv")).toEqual({ _source_url: "https://a.test/x.tsv", "a,b,c": "1,2,3", d: "4" });
    answer('title\tyear\n"Hamlet" Revisited\t2001\n"Weird\t2002\n', "text/tab-separated-values");
    expect(await run(job([{ url: u }]))).toEqual([{ _source_url: u, title: '"Hamlet" Revisited', year: "2001" }, { _source_url: u, title: '"Weird', year: "2002" }]);
  });

  it("a CSV that ends inside a quote is read, its first row is partial and says so", async () => {
    answer('a,b\n1,2\n"Weird,3\nmore,4\n', "text/csv");
    const rows = await run(job([{ url: u }]));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ _source_url: u, a: "1", b: "2", _status: "partial", _warning: expect.stringContaining("ends inside an open quote") });
    expect(rows[1]).toEqual({ _source_url: u, a: "Weird,3\nmore,4\n", b: "" }); // a field the quote swallowed
    answer('a,b\n1,2\n"ok",3\n', "text/csv");
    expect((await run(job([{ url: u }])))[0]).toEqual({ _source_url: u, a: "1", b: "2" });
  });

  it("a CSV or XML over 25 MB is one unsupported_format row: by its content-length before the body is read, else by the bytes read; JSON has no ceiling", async () => {
    const limit = "response too large (% MB) for json mode — the limit is 25 MB";
    const res = new Response("a,b\n1,2\n", { headers: { "content-type": "text/csv", "content-length": "60000000" } });
    const read = vi.spyOn(res, "arrayBuffer");
    const cancel = vi.spyOn(res.body as ReadableStream, "cancel");
    vi.stubGlobal("fetch", async () => res);
    expect(await only()).toEqual({ _source_url: u, _status: "unsupported_format", _error: limit.replace("%", "60"), _http_status: 200 });
    expect(read).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalled(); // the connection is not left streaming
    answer("a,b\n" + "1,2\n".repeat(6_500_000), "text/csv"); // 26 MB, no content-length
    expect((await only())._error).toBe(limit.replace("%", "26"));
    answer("<rss>" + "<a>1</a>".repeat(3_300_000) + "</rss>", "application/xml");
    expect((await only())._error).toBe(limit.replace("%", "26"));
    answer("a,b\n1,2\n", "text/plain", { "content-length": "60000000" }); // a .csv path says it is a CSV; a path that does not, may be JSON
    expect((await only("https://a.test/x.csv"))._error).toBe(limit.replace("%", "60"));
    answer(JSON.stringify({ data: [{ x: 1 }] }), "text/plain", { "content-length": "60000000" });
    expect(await only("https://a.test/raw")).toEqual({ _source_url: "https://a.test/raw", x: 1 });
    answer(JSON.stringify({ data: [{ x: "a".repeat(26_000_000) }] }), "application/json");
    expect(((await only()).x as string).length).toBe(26_000_000);
  });

  it("a 5000-level XML document is one unsupported_format row, never a throw; the next URL is still read", async () => {
    vi.stubGlobal("fetch", async (url: string) => (url.endsWith("deep") ? new Response("<a>".repeat(5000) + "x" + "</a>".repeat(5000), { headers: { "content-type": "application/xml" } }) : json({ data: [{ ok: 1 }] })));
    const rows = await run(job([{ url: "https://a.test/deep" }, { url: "https://a.test/next" }]));
    expect(rows[0]).toMatchObject({ _status: "unsupported_format", _error: "malformed XML at offset 600 — nesting deeper than 200 levels" });
    expect(rows[1]).toEqual({ _source_url: "https://a.test/next", ok: 1 });
  });

  it("XHTML and SVG are not data even with an <?xml prolog or a text/plain type; neither is an HTML login page on a .csv URL, a spreadsheet or a binary file", async () => {
    const xhtml = '<?xml version="1.0"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd"><html xmlns="http://www.w3.org/1999/xhtml"><body>hi</body></html>';
    const no = (type: string) => `not JSON, CSV or XML (${type}) — use mode text or details`;
    answer(xhtml, "text/plain");
    expect((await only())._error).toBe(no("text/plain"));
    answer(xhtml, "application/xml");
    expect((await only())._error).toBe(no("application/xml"));
    answer('<?xml version="1.0"?><!-- logo --><svg xmlns="http://www.w3.org/2000/svg"><g/></svg>', "text/xml");
    expect((await only())._error).toBe(no("text/xml"));
    answer("<!DOCTYPE html>\n<html><body>Sign in</body></html>", "text/plain");
    expect((await only("https://a.test/export.csv"))._error).toBe(no("text/plain"));
    answer("a,b\n1,2\n", "text/html"); // a .csv URL that answers an HTML type is a page
    expect((await only("https://a.test/export.csv"))._error).toBe(no("text/html"));
    answer("<!doctype html><p>Sign in", "text/csv");
    expect((await only())._error).toBe(no("text/csv"));
    answer(bytes("PK\x03\x04\x14\x00\x06\x00PK"), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect((await only("https://a.test/book.xlsx"))._error).toBe(no("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"));
    answer(bytes([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]), "application/vnd.ms-excel");
    expect((await only())._error).toBe(no("application/vnd.ms-excel"));
    answer("a,b\n1,2\n", "application/vnd.ms-excel"); // servers send a CSV download as ms-excel
    expect(await only()).toEqual({ _source_url: u, a: "1", b: "2" });
    answer('<?xml version="1.0"?><feed><entry><id>1</id></entry></feed>', "text/plain");
    expect(await only()).toEqual({ _source_url: u, id: "1" }); // a prolog alone does not make a page
    answer("<rdf:RDF><item><title>1</title></item></rdf:RDF>", "text/plain"); // RSS 1.0 is told by the body too
    expect(await only()).toEqual({ _source_url: u, title: "1" });
  });

  it("x-csv and comma-separated-values are CSV like text/csv", async () => {
    for (const type of ["text/x-csv", "application/x-csv", "text/comma-separated-values"]) {
      answer("a,b\n1,2\n", type);
      expect(await only()).toEqual({ _source_url: u, a: "1", b: "2" });
    }
  });
});

describe("an AWS WAF challenge instead of the data (HTTP 202, x-amzn-waf-action: challenge)", () => {
  it("is a blocked row that names the bot check and the way through, not a page to read with mode text", async () => {
    const challenge = `<!DOCTYPE html><html><head><title></title><script src="https://x.token.awswaf.com/a/b/c/challenge.js"></script></head><body><div id="challenge-container"></div></body></html>`;
    vi.stubGlobal("fetch", async () => new Response(challenge, { status: 202, headers: { "content-type": "text/html; charset=UTF-8", "x-amzn-waf-action": "challenge" } }));
    const [row] = await run(job([{ url: "https://a.test/api/x" }]));
    expect(row).toMatchObject({ _status: "blocked", _http_status: 202 });
    expect(row._error).toBe(
      `blocked:waf_challenge — the site's bot check (AWS WAF) answered instead of the data (HTTP 202); a fetch cannot pass it: open one of the site's pages first (detect_lists or scrape mode text on it, in the same browser) so the browser gets the check's token, then try again, or use browser: "chrome"; the token lasts a few minutes: open a page of the site again and rerun the blocked rows`,
    );
  });
});
