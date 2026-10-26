import { describe, expect, it } from "vitest";
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_SHOPIFY, DEFAULT_TEXT, type Recipe } from "@hasat/shared";
import { recipeSchema, recipeToJob } from "../src/recipe";

const base = { name: "Laptops", mode: "list", start: { urls: ["https://a.test/list"] } };
const parse = (x: object) => recipeSchema.parse({ ...base, ...x }) as Recipe;
const issues = (x: object) => {
  const r = recipeSchema.safeParse({ ...base, ...x });
  return r.success ? "" : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
};

describe("recipeSchema", () => {
  it("fills kind, version and run options", () => {
    expect(parse({})).toMatchObject({ kind: "hasat/recipe", schemaVersion: 1, options: DEFAULT_OPTIONS });
    expect(parse({ options: { concurrency: 5 } }).options).toEqual({ ...DEFAULT_OPTIONS, concurrency: 5 });
  });

  it("accepts 5-field and seconds cron, rejects garbage", () => {
    expect(parse({ schedule: { cron: "0 8 * * *", enabled: true } }).schedule!.cron).toBe("0 8 * * *");
    expect(parse({ schedule: { cron: "*/2 * * * * *", enabled: true } }).schedule!.cron).toBe("*/2 * * * * *");
    expect(issues({ schedule: { cron: "every day", enabled: true } })).toMatch(/schedule\.cron: invalid cron/);
  });

  it("keeps secrets out: sinks are config names or secret-free file sinks", () => {
    expect(parse({ sinks: ["warehouse", { type: "csv" }] }).sinks).toEqual(["warehouse", { type: "csv" }]);
    expect(issues({ sinks: [{ type: "webhook", url: "https://h.test", secret: "s" }] })).toMatch(/^sinks/);
    expect(issues({ sinks: [{ type: "csv", path: "/etc/x" }] })).toMatch(/^sinks/);
  });

  it("only http(s) start urls; a list recipe has one, or several (the same list on each), or urlsFrom", () => {
    expect(issues({ start: { urls: ["file:///etc/passwd"] } })).toMatch(/http/);
    expect(issues({ start: { urls: ["https://a.test/1", "https://a.test/2"] } })).toBe("");
    expect(issues({ start: {} })).toMatch(/list recipes need start\.urls or urlsFrom/);
    expect(issues({ start: {}, urlsFrom: { recipeId: "rcp_films", column: "link" } })).toBe("");
    expect(issues({ mode: "api", start: { urls: ["https://a.test/1", "https://a.test/2"] }, api: { urlPattern: "/x", itemsPath: "$.a" } })).toMatch(/exactly one/);
  });

  it("navigate/click_button need a next button; list and item exclude each other", () => {
    expect(issues({ pagination: { method: "navigate" } })).toMatch(/needs next/);
    expect(parse({ pagination: { method: "navigate", nextCss: "a.next" } }).pagination).toMatchObject({ nextCss: "a.next" });
    expect(issues({ item: "div.card", list: { container: { candidates: [{ type: "css", value: "#g" }] }, fields: "auto" } })).toMatch(/either list/);
  });

  it("details take no list, item or pagination; an enabled schedule needs start urls", () => {
    const det = { mode: "details", start: {} };
    expect(issues({ ...det, item: "div.card" })).toMatch(/details recipes take no list/);
    expect(issues({ ...det, pagination: { method: "scroll" } })).toMatch(/details recipes take no list/);
    expect(issues({ ...det, schedule: { cron: "0 8 * * *", enabled: true } })).toMatch(/start\.urls/);
    expect(issues({ ...det, schedule: { cron: "0 8 * * *", enabled: false } })).toBe("");
  });
});

describe("recipeToJob", () => {
  const picked = { container: { candidates: [{ type: "css" as const, value: "#grid" }], byteSize: 900 }, item: "div.card", fields: "auto" as const };
  const next = { candidates: [{ type: "xpath" as const, value: '//a[.="›"]' }], text: "›" };

  it("a picked list runs as is with its picked next button", () => {
    expect(recipeToJob(parse({ list: picked, pagination: { method: "navigate", next } }))).toMatchObject({
      mode: "list",
      url: "https://a.test/list",
      list: picked,
      pagination: { method: "navigate", next },
    });
  });

  it("an agent list re-detects by item; no pagination by default", () => {
    expect(recipeToJob(parse({ item: "div.card", fields: [{ name: "t", css: "h3" }] }))).toEqual({
      mode: "list",
      url: "https://a.test/list",
      candidate: 0,
      item: "div.card",
      list: undefined,
      fields: [{ name: "t", css: "h3" }],
      pagination: { method: "none" },
      options: DEFAULT_OPTIONS,
    });
  });

  it("a list over several pages: start.urls beyond one, urls at run time or urlsFrom's rows go to the job as urls; one start url stays one page", () => {
    const urls = ["https://a.test/1", "https://a.test/2"];
    expect(recipeToJob(parse({ item: "div.card", start: { urls } }))).toMatchObject({ mode: "list", url: urls[0], urls, item: "div.card" });
    expect(recipeToJob(parse({ item: "div.card" }), urls)).toMatchObject({ url: urls[0], urls });
    expect(recipeToJob(parse({ item: "div.card", start: {}, urlsFrom: { recipeId: "rcp_films", column: "link" } }), undefined, [{ link: urls[0] }, { link: urls[1] }])).toMatchObject({ url: urls[0], urls });
    expect("urls" in recipeToJob(parse({ item: "div.card" }))).toBe(false);
  });

  it("details: json_ld by default, picked steps when given, urls at run time", () => {
    const d = parse({ mode: "details", start: {} });
    expect(() => recipeToJob(d)).toThrow(/no start urls/);
    expect(recipeToJob(d, ["https://a.test/1"])).toMatchObject({ mode: "details", urls: ["https://a.test/1"], actions: ["json_ld"] });
    const steps = [{ kind: "action", action: "phone" }];
    expect(recipeToJob(parse({ mode: "details", start: { urls: ["https://a.test/1"] }, details: { steps } }))).toMatchObject({ actions: [], steps });
  });

  it("api recipes need one url and an endpoint", () => {
    expect(issues({ mode: "api" })).toMatch(/api recipes need api/);
    const r = parse({ mode: "api", api: { urlPattern: "https://a.test/api/items", itemsPath: "$.data.items" }, pagination: { method: "scroll" } });
    expect(recipeToJob(r)).toEqual({ mode: "api", url: "https://a.test/list", api: r.api, pagination: { method: "scroll" }, options: DEFAULT_OPTIONS });
  });
});

describe("contacts, images and text recipes", () => {
  const urls = ["https://a.test/1", "https://a.test/2"];
  it("many urls (or urls at run time) and their options", () => {
    expect(recipeToJob(parse({ mode: "contacts", start: { urls }, contacts: { maxDepth: 2 } }))).toEqual({ mode: "contacts", urls, contacts: { ...DEFAULT_CONTACTS, maxDepth: 2 }, options: DEFAULT_OPTIONS });
    expect(recipeToJob(parse({ mode: "images", start: {} }), urls)).toEqual({ mode: "images", urls, options: DEFAULT_OPTIONS });
    expect(recipeToJob(parse({ mode: "text", start: { urls } }))).toEqual({ mode: "details", urls, actions: [], steps: [{ kind: "text", options: DEFAULT_TEXT }], options: DEFAULT_OPTIONS });
    expect(issues({ mode: "text", start: { urls }, item: "div.x" })).toMatch(/text recipes take no list/);
  });
});

describe("images_dir inline sink", () => {
  it("a recipe may name it with a template, never a path", () => {
    expect(parse({ mode: "images", sinks: [{ type: "images_dir", template: "{index}" }] }).sinks).toEqual([{ type: "images_dir", template: "{index}" }]);
    expect(issues({ sinks: [{ type: "images_dir", path: "/etc" }] })).toMatch(/^sinks/);
    expect(issues({ mode: "api", api: { urlPattern: "/x", itemsPath: "items" }, sinks: [{ type: "images_dir" }] })).toMatch(/images_dir sinks need an images recipe/);
  });
});

describe("shopify and maps recipes", () => {
  it("exactly one start url; no list options", () => {
    expect(issues({ mode: "shopify", start: { urls: ["https://a.test/1", "https://a.test/2"] } })).toMatch(/exactly one/);
    expect(issues({ mode: "maps", item: "div.x" })).toMatch(/maps recipes take no list/);
    expect(recipeToJob(parse({ mode: "shopify" }))).toEqual({ mode: "shopify", url: "https://a.test/list", shopify: DEFAULT_SHOPIFY, options: DEFAULT_OPTIONS });
    expect(recipeToJob(parse({ mode: "maps" }))).toEqual({ mode: "maps", url: "https://a.test/list", options: DEFAULT_OPTIONS });
    expect(parse({ mode: "details", start: {}, details: { steps: [{ kind: "action", action: "google_maps" }] } }).details).toEqual({ steps: [{ kind: "action", action: "google_maps" }] });
  });
});

describe("recipe unblocker", () => {
  it("is carried into the job; never a solver", () => {
    expect(recipeToJob(parse({ mode: "maps", unblocker: { consent_banner: "warn" } }))).toEqual({ mode: "maps", url: "https://a.test/list", options: DEFAULT_OPTIONS, unblocker: { consent_banner: "warn" } });
    expect(issues({ unblocker: { solver: { key: "k" } } })).toMatch(/^unblocker/);
  });
});
