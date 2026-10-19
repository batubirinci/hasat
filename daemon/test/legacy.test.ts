import { describe, expect, it } from "vitest";
import { importLegacy } from "../src/legacy";
import { recipeSchema } from "../src/recipe";

const legacy = (actions: object[], extra: object = {}) => ({
  kind: "ultimate-web-scraper/recipe",
  schemaVersion: 1,
  id: "rcp_lx3k_ab12",
  name: "Laptops",
  toolType: "listExtractor",
  context: { url: "https://shop.test/laptops", title: "Laptops" },
  automation: { runnerType: "listExtractor", actions, metadata: {} },
  ...extra,
});
// the original's recorded payloads (docs/research, "Exact runtime payloads")
const LIST = {
  type: "EXTRACT_LIST",
  extractionMethod: "automatic",
  allSelectors: [
    { type: "selector", value: "div.col-lg-9 > div.row", byteSize: 154398 },
    { type: "xpath", value: "//div[3]/div[1]/div[2]/div[1]", byteSize: 154398 },
  ],
  selector: "div.col-lg-9 > div.row",
};
const NEXT = {
  type: "LOAD_MORE",
  method: "navigate",
  attempts: -1,
  buttonSelectors: ['//a[contains(string(),"›")]', { type: "selector", value: "a.page-link[rel=next]" }],
  expectedByteSize: 164,
  navigationDelay: 1000,
  contentLoadDelay: 1000,
  pageLoadDelay: 1500,
  urlChangeTimeout: 5000,
};
const SCROLL = { type: "LOAD_MORE", method: "scroll", attempts: 3, maxNoChanges: 2, contentLoadDelay: 1000 };

describe("importLegacy", () => {
  it("list + next page → a picked list (fields auto) and its next button", () => {
    const { raw, warnings } = importLegacy(legacy([LIST, NEXT]));
    const r = recipeSchema.parse(raw);
    expect(r).toMatchObject({ id: "rcp_lx3k_ab12", name: "Laptops", mode: "list", start: { urls: ["https://shop.test/laptops"] } });
    expect(r.list).toEqual({
      container: { candidates: [{ type: "css", value: "div.col-lg-9 > div.row" }, { type: "xpath", value: "//div[3]/div[1]/div[2]/div[1]" }], byteSize: 154398 },
      fields: "auto",
    });
    expect(r.pagination).toEqual({
      method: "navigate",
      next: { candidates: [{ type: "xpath", value: '//a[contains(string(),"›")]' }, { type: "css", value: "a.page-link[rel=next]" }], byteSize: 164 },
      delays: { navigationMs: 1000, pageLoadMs: 1500, contentLoadMs: 1000 },
    });
    expect(warnings).toEqual([]);
  });

  it("scroll attempts become maxPages", () => {
    expect(recipeSchema.parse(importLegacy(legacy([LIST, SCROLL])).raw).pagination).toEqual({ method: "scroll", maxPages: 4, delays: { contentLoadMs: 1000 } });
  });

  it("page extractor → details with its actions and options; urls come at run time", () => {
    const pages = {
      type: "EXTRACT_PAGES",
      config: { maxConcurrentTabs: 5, delayBetweenRequests: 1000, timeoutPerPage: 30000, randomizeDelays: true, delayRandomizationRange: 50 },
      steps: [{ kind: "action", actionId: "json_ld" }, { kind: "action", actionId: "page_metadata" }],
    };
    const { raw, warnings } = importLegacy(legacy([pages], { toolType: "pageExtractor" }));
    expect(recipeSchema.parse(raw)).toMatchObject({
      mode: "details",
      start: {},
      details: { steps: [{ kind: "action", action: "json_ld" }, { kind: "action", action: "page_metadata" }] },
      options: { concurrency: 5, delayMs: 1000, jitterPct: 50, timeoutMs: 30000 },
    });
    expect(warnings).toEqual([expect.stringMatching(/run_recipe/)]);
  });

  it("lists everything it cannot convert in one error", () => {
    expect(() =>
      importLegacy(legacy([LIST, { type: "LOAD_MORE", method: "event" }, { type: "LOAD_MORE", method: "bulk_extraction" }, { type: "EXTRACT_PAGES_PHONE" }])),
    ).toThrow(/unsupported: LOAD_MORE method "event"; LOAD_MORE method "bulk_extraction"; EXTRACT_PAGES_PHONE/);
    expect(() => importLegacy(legacy([{ type: "EXTRACT_PAGES", steps: [{ kind: "elements", elements: [] }] }]))).toThrow(/element steps/);
    expect(() => importLegacy(legacy([]))).toThrow(/no EXTRACT_LIST or EXTRACT_PAGES/);
  });

  it("refuses a list that feeds a page extractor rather than dropping the list", () => {
    const pages = { type: "EXTRACT_PAGES", steps: [{ kind: "action", actionId: "json_ld" }] };
    expect(() => importLegacy(legacy([LIST, NEXT, pages]))).toThrow(/unsupported: EXTRACT_LIST together with EXTRACT_PAGES/);
    expect(() => importLegacy(legacy([pages, LIST]))).toThrow(/EXTRACT_LIST together with EXTRACT_PAGES/);
  });

  it("method names are looked up as own keys only", () => {
    for (const method of ["constructor", "__proto__", "toString"])
      expect(() => importLegacy(legacy([LIST, { ...NEXT, method }]))).toThrow(`LOAD_MORE method "${method}"`);
  });
});

describe("importLegacy (email and text extractors)", () => {
  const email = {
    type: "EXTRACT_PAGES_EMAIL",
    config: { maxConcurrentTabs: 2, maxDepth: 2, maxLinksPerPage: 5, stayOnDomain: false, domainFilters: ["shop.test"], enableSocialMediaDetection: true, socialMediaPlatforms: { linkedin: true, github: true, twitter: false } },
  };

  it("email extractor → contacts; text extractor → text; urls at run time", () => {
    const { raw, warnings } = importLegacy(legacy([email]));
    expect(recipeSchema.parse(raw)).toMatchObject({
      mode: "contacts",
      contacts: { emails: true, social: true, platforms: ["linkedin", "github"], maxDepth: 2, maxLinksPerPage: 5, stayOnDomain: false, domainFilters: ["shop.test"] },
      options: { concurrency: 2 },
    });
    expect(warnings).toEqual([expect.stringMatching(/run_recipe/)]);
    expect(importLegacy(legacy([{ ...email, config: { enableSubPageScanning: false } }])).raw.contacts).toEqual({ maxDepth: 0 });
    expect(recipeSchema.parse(importLegacy(legacy([{ type: "EXTRACT_PAGES_TEXT", config: { removeAds: false } }])).raw)).toMatchObject({ mode: "text", text: { removeAds: false, cleanText: true } });
  });

  it("legacy domain filters are normalized (@, scheme, path); invalid ones are dropped with a warning", () => {
    const { raw, warnings } = importLegacy(legacy([{ ...email, config: { domainFilters: ["@Shop.test", "https://www.b.test/contact", "c.test:8080", "not a domain", 3] } }]));
    expect(recipeSchema.parse(raw).contacts?.domainFilters).toEqual(["shop.test", "www.b.test", "c.test"]);
    expect(warnings).toContain('domain filters dropped (not a domain): "not a domain", 3');
  });

  it("a list feeding one of them, or two page extractors, are refused", () => {
    expect(() => importLegacy(legacy([LIST, email]))).toThrow(/EXTRACT_LIST together with EXTRACT_PAGES_EMAIL/);
    expect(() => importLegacy(legacy([email, { type: "EXTRACT_PAGES_TEXT" }]))).toThrow(/more than one page extractor/);
  });
});

describe("importLegacy (Google Maps extractor)", () => {
  it("→ details with the google_maps action; urls at run time", () => {
    const { raw, warnings } = importLegacy(legacy([{ type: "EXTRACT_PAGES_GOOGLE_MAPS", config: { maxConcurrentTabs: 2 } }]));
    expect(recipeSchema.parse(raw)).toMatchObject({ mode: "details", details: { steps: [{ kind: "action", action: "google_maps" }] }, options: { concurrency: 2 } });
    expect(warnings).toEqual([expect.stringMatching(/run_recipe/)]);
  });
});
