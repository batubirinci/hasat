import { describe, expect, it } from "vitest";
import { flatten, getPath } from "@hasat/shared";
import { apiEmptyReason, apiHints, apiRows, findItemsPath, netRecord, pathTemplate, summarize, type NetRecord } from "../src/core/netapi";

const rec = (url: string, body: unknown, method = "GET"): NetRecord => ({ url, method, status: 200, body });
const items = (n: number, from = 1) => Array.from({ length: n }, (_, k) => ({ id: from + k, name: `Item ${from + k}`, meta: { sku: `S${from + k}`, tags: ["a"] }, price: null }));

describe("netapi", () => {
  it("pathTemplate drops the query and generalises ids", () => {
    expect(pathTemplate("https://s.test/api/items?page=2")).toBe("https://s.test/api/items");
    expect(pathTemplate("https://s.test/api/users/123/orders/6f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f")).toBe("https://s.test/api/users/:id/orders/:id");
  });

  it("findItemsPath picks the largest array of objects", () => {
    expect(findItemsPath({ meta: { tags: [{ a: 1 }] }, data: { items: items(3) } })).toBe("$.data.items");
    expect(findItemsPath(items(2))).toBe("$");
    expect(findItemsPath({ ids: [1, 2, 3] })).toBeNull();
    expect(getPath({ data: { items: [1] } }, "$.data.items")).toEqual([1]);
  });

  it("findItemsPath goes into React element arrays, never into a list of objects", () => {
    expect(findItemsPath(["$", "$L1b", null, { initialListing: { models: [{ a: 1 }, { a: 2 }, { a: 3 }] } }])).toBe("$[3].initialListing.models");
    // a list of 2 products whose first has 5 variants stays the products
    expect(findItemsPath({ items: [{ id: 1, variants: [{ v: 1 }, { v: 2 }, { v: 3 }, { v: 4 }, { v: 5 }] }, { id: 2 }] })).toBe("$.items");
  });

  it("findItemsPath descends only into React elements (and lists of them), nothing else changes", () => {
    expect(findItemsPath([["$", "$L1", null, { m: [{ a: 1 }, { a: 2 }, { a: 3 }] }]])).toBe("$[0][3].m"); // a children list
    expect(findItemsPath([[{ a: 1 }, { a: 2 }], [{ a: 3 }]])).toBeNull(); // pages of a list
    expect(findItemsPath({ results: [[{ a: 1 }], [{ a: 2 }]], related: [{ b: 1 }] })).toBe("$.related");
    expect(findItemsPath({ id: 1, attrs: ["red", "blue", { stock: [{ s: 1 }, { s: 2 }, { s: 3 }] }] })).toBeNull();
  });

  it("apiHints: the site is the registrable domain (co.uk, com.tr), and only real doc paths count", () => {
    expect(apiHints(["https://docs.other.co.uk/", "https://www.bbc.co.uk/developer/", "https://developer.bbc.co.uk/"], "https://www.bbc.co.uk/news")).toEqual([
      "https://www.bbc.co.uk/developer/",
      "https://developer.bbc.co.uk/",
    ]);
    expect(apiHints(["https://docs.abc.com/"], "https://www.abc.com/")).toEqual(["https://docs.abc.com/"]); // a 3-letter name is not a suffix
    expect(
      apiHints(
        ["https://shop.test/api/auth/signin", "https://shop.test/api/og", "https://shop.test/api-keys", "https://shop.test/docs", "https://shop.test/docs?ref=nav", "https://shop.test/p/doc-martens-1460", "https://shop.test/settings/api"],
        "https://shop.test/",
      ),
    ).toEqual(["https://shop.test/docs", "https://shop.test/settings/api"]);
  });

  it("apiHints: same-site links to docs, an API reference, developers or llms.txt — at most 5, each once, no other site", () => {
    const page = "https://openrouter.ai/models";
    expect(
      apiHints(
        [
          "https://openrouter.ai/docs/quickstart",
          "https://openrouter.ai/docs/quickstart#top",
          "https://openrouter.ai/docs/api-reference/list-available-models",
          "https://openrouter.ai/llms.txt",
          "https://openrouter.ai/models/anthropic/claude",
          "https://docs.openrouter.ai/",
          "https://github.com/OpenRouterTeam/docs",
          "https://openrouter.ai/developers",
          "https://openrouter.ai/api/v1/models",
          "mailto:hi@openrouter.ai",
        ],
        page,
      ),
    ).toEqual([
      "https://openrouter.ai/docs/quickstart",
      "https://openrouter.ai/docs/api-reference/list-available-models",
      "https://openrouter.ai/llms.txt",
      "https://docs.openrouter.ai/",
      "https://openrouter.ai/developers",
    ]);
  });

  it("flatten keeps JSON types and opens nested objects as a.b.c, four levels deep; arrays and deeper objects are JSON text", () => {
    expect(flatten({ id: 1, meta: { sku: "S1", tags: ["a"] }, price: null, ok: true })).toEqual({ id: 1, "meta.sku": "S1", "meta.tags": '["a"]', price: null, ok: true });
    expect(flatten({ benchmark_data: { evaluations: { artificial_analysis_intelligence_index: 60.5 } }, a: { b: { c: { d: { e: 1 } } } } })).toEqual({
      "benchmark_data.evaluations.artificial_analysis_intelligence_index": 60.5,
      "a.b.c.d": '{"e":1}',
    });
  });

  it("apiRows keeps the matching responses only", () => {
    const recs = [rec("https://s.test/api/items?page=1", { data: { items: items(2) } }), rec("https://s.test/api/other", { data: { items: items(5) } })];
    expect(apiRows(recs, { urlPattern: "https://s.test/api/items", itemsPath: "$.data.items" }).map((r) => r.id)).toEqual([1, 2]);
    expect(apiRows(recs, { urlPattern: "/api/items", itemsPath: "$.data.items" })).toHaveLength(2); // a plain substring works too
  });

  it("findItemsPath goes into the nodes of a JSON-LD @graph (typed nodes of several types): Dribbble's ItemList, named by its @type", () => {
    const shots = Array.from({ length: 48 }, (_, i) => ({
      "@type": "ListItem",
      position: i + 1,
      item: { "@type": "CreativeWork", name: `Shot ${i + 1}`, url: `https://dribbble.com/shots/${i + 1}`, image: `https://cdn.dribbble.com/userupload/${i + 1}/file/a.png`, creator: { "@type": "Person", name: "D" } },
    }));
    const ld = {
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "CollectionPage", "@id": "https://dribbble.com/search/x#page", url: "https://dribbble.com/search/x", name: "Browse", isPartOf: { "@id": "https://dribbble.com/#website" } },
        { "@type": "WebSite", "@id": "https://dribbble.com/#website", url: "https://dribbble.com", name: "Dribbble" },
        { "@type": "Organization", "@id": "https://dribbble.com/#organization", name: "Dribbble", sameAs: ["https://x.com/dribbble"] },
        { "@type": "ItemList", itemListElement: shots },
      ],
    };
    const path = "$.@graph[?(@['@type']=='ItemList')].itemListElement";
    expect(findItemsPath(ld)).toBe(path);
    expect(getPath(ld, path)).toHaveLength(48);
    expect(getPath(ld, "$.@graph[3].itemListElement")).toBe(getPath(ld, path)); // the index form keeps working
    // two nodes of that type: the index; a graph of one type is itself the list; a list of objects is never walked into
    const two = { "@graph": [{ "@type": "WebPage" }, { "@type": "ItemList", itemListElement: items(2) }, { "@type": "ItemList", itemListElement: items(9) }] };
    expect(findItemsPath(two)).toBe("$.@graph[2].itemListElement");
    expect(findItemsPath({ "@graph": [{ "@type": "Product", review: items(60) }, { "@type": "Product", review: items(1) }] })).toBe("$.@graph");
    expect(findItemsPath({ data: Array.from({ length: 10 }, (_, i) => ({ id: i, lines: items(50) })) })).toBe("$.data");
    expect(findItemsPath({ "@graph": [{ "@type": "WebPage" }, { "@type": "BreadcrumbList", itemListElement: items(2) }, { "@type": "WebSite" }] })).toBe("$.@graph"); // the graph is larger
    // capture_api: the ItemList's 48 items, the next_call path, and each @graph node's @type for the detail view
    const [e] = summarize([rec("embedded:ld_json/0", ld, "EMBED")]);
    expect(e).toMatchObject({ url_pattern: "embedded:ld_json/0", items_path: path, item_count: 48, graph_types: ["CollectionPage", "WebSite", "Organization", "ItemList"] });
    expect(e.sample[0]).toMatchObject({ position: 1, "item.name": "Shot 1", "item.creator.name": "D" });
    expect(summarize([rec("https://s.test/api/items", { data: items(3) })])[0].graph_types).toBeUndefined();
    expect(apiRows([rec("embedded:ld_json/0", ld, "EMBED")], { urlPattern: "embedded:ld_json/0", itemsPath: path, fields: [{ name: "url", path: "$.item.url" }] })).toHaveLength(48);
  });

  it("findItemsPath goes into typed nodes under @graph only: an XML feed whose type attributes became @type, a Hydra collection stay lists", () => {
    const link = (n: number) => Array.from({ length: n }, (_, i) => ({ "@type": "boardgamecategory", "@id": String(1000 + i), "@value": `Category ${i}` }));
    const bgg = { items: { "@termsofuse": "https://boardgamegeek.com/xmlapi/termsofuse", item: [{ "@type": "boardgame", "@id": "13", name: { "@type": "primary", "@value": "Catan" }, link: link(30) }, { "@type": "boardgameexpansion", "@id": "926", link: link(3) }] } };
    expect(findItemsPath(bgg)).toBe("$.items.item");
    const offers = Array.from({ length: 5 }, (_, i) => ({ "@id": `/offers/${i}`, "@type": "Offer", price: i }));
    const hydra = { "@context": "/contexts/Product", "@id": "/products", "@type": "hydra:Collection", "hydra:member": [{ "@id": "/products/1", "@type": "Product", offers }, { "@id": "/offers/9", "@type": "Offer" }], "hydra:totalItems": 2 };
    expect(findItemsPath(hydra)).toBe("$.hydra:member");
    expect(findItemsPath([{ "@type": "Organization", contactPoint: items(4) }, { "@type": "WebSite" }])).toBe("$"); // a top-level array of JSON-LD nodes is no @graph
  });

  it("summarize keeps its order: a list of items before a single object that matches the page a little more (/api/me)", () => {
    const words = Array.from({ length: 100 }, (_, i) => `w${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}xx`);
    const eps = summarize(
      [rec("https://s.test/api/me", { name: words.slice(0, 31).join(" ") }), rec("https://s.test/api/products", { data: Array.from({ length: 100 }, (_, i) => ({ id: i, name: words.slice(31, 60).join(" ") })) })],
      { url: "https://s.test/shop", text: words.join(" ") },
    );
    expect(eps.map((e) => [e.url_pattern, e.item_count, e.page_text_match])).toEqual([
      ["https://s.test/api/products", 100, 0.29],
      ["https://s.test/api/me", 0, 0.31],
    ]);
  });

  it("summarize groups by method + pattern, most items first", () => {
    const eps = summarize([
      rec("https://s.test/api/me", { name: "x" }),
      rec("https://s.test/api/items?page=1", { data: { items: items(4) } }),
      rec("https://s.test/api/items?page=2", { data: { items: items(4, 5) } }),
    ]);
    expect(eps[0]).toEqual({
      url_pattern: "https://s.test/api/items",
      method: "GET",
      count: 2,
      status: 200,
      items_path: "$.data.items",
      item_count: 4,
      item_shape: { id: "number", name: "string", meta: "object", price: "null" },
      sample: [flatten(items(1)[0]), flatten(items(1, 2)[0])],
      query_params: { page: "1" },
      example_url: "https://s.test/api/items?page=1",
      varying_params: ["page"],
    });
    expect(eps[1]).toMatchObject({ url_pattern: "https://s.test/api/me", items_path: null, item_count: 0 });
  });

  it("summarize describes a group by its response with the most items (GraphQL, ?action=)", () => {
    const [ep] = summarize([rec("https://s.test/graphql", { data: { me: { id: 1 } } }, "POST"), rec("https://s.test/graphql", { data: { search: { items: items(3) } } }, "POST")]);
    expect(ep).toMatchObject({ url_pattern: "https://s.test/graphql", count: 2, items_path: "$.data.search.items", item_count: 3 });
    expect(ep.sample).toHaveLength(2);
  });

  it("summarize: the query of the response with the most items, secrets masked, the params that vary and the ones the page URL holds; ranked by page text", () => {
    const eps = summarize(
      [
        rec("https://s.test/stats?permaslug=lab1%2Fmodel-1&period=week&api_key=SECRET", { data: { providers: items(3), model: "lab1/model-1 throughput" } }),
        rec("https://s.test/stats?permaslug=lab2%2Fmodel-2&period=week&api_key=SECRET", { data: { providers: items(1) } }),
        rec("https://x.test/v1/client", { response: { sessions: items(4) } }),
      ],
      { url: "https://s.test/models/lab1/model-1", text: "Throughput chart for lab1/model-1 providers" },
    );
    expect(eps[0]).toMatchObject({
      url_pattern: "https://s.test/stats",
      query_params: { permaslug: "lab1/model-1", period: "week", api_key: "<masked>" },
      example_url: "https://s.test/stats?permaslug=lab1%2Fmodel-1&period=week&api_key=%3Cmasked%3E",
      varying_params: ["permaslug"],
      page_params: ["permaslug"],
    });
    expect(eps[0].page_text_match).toBe(0.5); // "throughput" and "model" of throughput, chart, model, providers
    expect(eps[1]).toMatchObject({ url_pattern: "https://x.test/v1/client", item_count: 4, page_text_match: 0 }); // more items, nothing of the page
    expect(eps[1].query_params).toBeUndefined();
  });

  it("summarize: values_from names the endpoint whose items hold a query value the page URL does not (the most items wins)", () => {
    const models = (n: number) => Array.from({ length: n }, (_, k) => ({ slug: `lab/m${k}`, permaslug: `lab/m${k}-2026`, name: `M${k}` }));
    const eps = summarize(
      [
        rec("https://s.test/stats?permaslug=lab%2Fm1-2026&range=1w", { data: [{ x: "d1", y: 1 }] }),
        rec("https://s.test/author-models?author=lab", { data: { models: models(5) } }),
        rec("https://s.test/featured", { data: models(2) }),
      ],
      { url: "https://s.test/lab/m1", text: "M1" },
    );
    expect(eps.find((e) => e.url_pattern === "https://s.test/stats")?.values_from).toEqual({
      param: "permaslug",
      url_pattern: "https://s.test/author-models",
      items_path: "$.data.models",
      path: "$.permaslug",
      distinct: 5,
      alternatives: [{ url_pattern: "https://s.test/featured", items_path: "$.data", path: "$.permaslug", distinct: 2 }],
    });
    expect(eps.find((e) => e.url_pattern === "https://s.test/author-models")?.values_from).toBeUndefined();
  });

  it("summarize: values_from takes the list with the most distinct values, not the most rows; the next ones are alternatives", () => {
    // AA's benchmarks: 616 rows but 355 models; the catalog: fewer rows, 382 models — a fan-out over AA would miss 27
    const aa = Array.from({ length: 616 }, (_, k) => ({ permaslug: `lab/m${k % 355}-2026`, score: k }));
    const catalog = Array.from({ length: 400 }, (_, k) => ({ permaslug: `lab/m${k % 382}-2026`, provider: k }));
    const eps = summarize(
      [
        rec("https://s.test/stats?permaslug=lab%2Fm1-2026&range=1w", { data: [{ x: "d1", y: 1 }] }),
        rec("https://s.test/aa/all", { data: aa }),
        rec("https://s.test/catalog", { data: catalog }),
        rec("https://s.test/this-model", { data: Array.from({ length: 700 }, (_, k) => ({ permaslug: "lab/m1-2026", day: k })) }), // one value only: no source
      ],
      { url: "https://s.test/lab/m1", text: "M1" },
    );
    expect(eps.find((e) => e.url_pattern === "https://s.test/stats")?.values_from).toEqual({
      param: "permaslug",
      url_pattern: "https://s.test/catalog",
      items_path: "$.data",
      path: "$.permaslug",
      distinct: 382,
      alternatives: [{ url_pattern: "https://s.test/aa/all", items_path: "$.data", path: "$.permaslug", distinct: 355 }],
    });
  });

  it("apiEmptyReason: no response matched (naming what the page called), the path holds no list (naming candidates), or the filter kept none", () => {
    const recs = [rec("https://s.test/api/items?page=1", { data: { items: items(2) } }), rec("https://s.test/api/me", { name: "x" })];
    expect(apiEmptyReason(recs, { urlPattern: "https://s.test/api/products", itemsPath: "$.data" })).toBe(
      "no rows: no JSON response matched url_pattern https://s.test/api/products — the page called https://s.test/api/items, https://s.test/api/me; capture_api lists them",
    );
    expect(apiEmptyReason(recs, { urlPattern: "/api/items", itemsPath: "$.items" })).toBe("no rows: url_pattern matched 1 response but items_path $.items holds no list of objects — try items_path $.data.items");
    expect(apiEmptyReason(recs, { urlPattern: "/api/items", itemsPath: "$.data.items", filter: "$.id > 99" })).toBe("no rows: filter $.id > 99 kept none of the items at $.data.items");
  });

  it("netRecord: the relay forwards JSON objects/arrays ≤ 1 MB only", () => {
    expect(netRecord({ url: "https://s.test/a", method: "GET", status: 200, body: { a: 1 } })).toEqual({ url: "https://s.test/a", method: "GET", status: 200, body: { a: 1 } });
    expect(netRecord({ url: "u", method: "GET", status: 200, body: [1] })).not.toBeNull();
    for (const body of ["str", 1, null, { a: "x".repeat(1_000_001) }]) expect(netRecord({ url: "u", method: "GET", status: 200, body })).toBeNull();
    expect(netRecord(null)).toBeNull();
  });

  it("netRecord: a too_large stub keeps json_like as jsonLike when it is a boolean, and nothing else", () => {
    const stub = { url: "https://s.test/b", method: "GET", status: 200, skipped: "too_large", bytes: 2_000_000, content_type: "text/html" };
    expect(netRecord({ ...stub, json_like: true })).toMatchObject({ skipped: "too_large", jsonLike: true, content_type: "text/html" });
    expect(netRecord({ ...stub, json_like: false })).toMatchObject({ jsonLike: false });
    expect(netRecord(stub)).not.toHaveProperty("jsonLike");
    expect(netRecord({ ...stub, json_like: "yes" })).not.toHaveProperty("jsonLike"); // the page can post anything
  });
});
