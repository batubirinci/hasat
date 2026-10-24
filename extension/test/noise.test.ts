import { describe, expect, it } from "vitest";
import { couldBeJson, isNoise } from "@hasat/shared";

describe("isNoise", () => {
  it("sign-in, analytics, flags and newsletter calls — on their own hosts or proxied by the site — but not content", () => {
    for (const u of ["https://clerk.example.com/v1/client", "http://localhost:1/v1/environment", "https://api.segment.io/v1/t", "https://s.test/initialize", "https://openrouter.ai/api/frontend/statsig-bootstrap", "https://s.test/newsletter/status", "https://openrouter.ai/api/frontend/v1/private/signup-cf-metadata", "https://openrouter.ai/ingest/i/v0/e/", "https://openrouter.ai/ingest/e/", "https://s.test/ingest/decide"])
      expect(isNoise(u), u).toBe(true);
    for (const u of ["https://openrouter.ai/api/frontend/v1/all-providers", "https://s.test/stats/throughput", "https://s.test/api/v1/models", "https://s.test/api/ingest/jobs", "embedded:next_data"]) expect(isNoise(u), u).toBe(false);
  });

  it("cookie-consent managers: OneTrust, Cookiebot, Usercentrics, Didomi, TrustArc, Quantcast, consensu.org and cmp / consent hosts", () => {
    for (const u of [
      "https://cdn.cookielaw.org/consent/0123-4567/0123-4567.json",
      "https://geolocation.onetrust.com/cookieconsentpub/v1/geo/location",
      "https://consent.cookiebot.com/logconsent.ashx",
      "https://config.eu.usercentrics.eu/settings/abc/latest/en.json",
      "https://api.privacy-center.org/v1/events",
      "https://sdk.privacy-center.org/loader.js",
      "https://api.didomi.io/consents",
      "https://consent.trustarc.com/get?name=x.json",
      "https://cmp.quantcast.com/choice/abc/site/choice.js",
      "https://vendorlist.consensu.org/v2/vendor-list.json",
      "https://cmp.example.com/config.json",
      "https://consent.example.com/api/settings",
    ])
      expect(isNoise(u), u).toBe(true);
    for (const u of ["https://s.test/api/consent/preferences", "https://s.test/cookie-consent/state", "https://s.test/api/v1/gdpr", "https://s.test/privacy-center/config", "https://s.test/cookieconsentpub/v1/x"]) expect(isNoise(u), u).toBe(true);
  });

  it("consent words are path segments, not substrings: a site's own content is kept", () => {
    for (const u of ["https://s.test/api/consultants", "https://s.test/api/gdpr-fines", "https://s.test/api/privacy-policies/list", "https://s.test/api/cmpx/items", "https://cmpdb.example.com/api/items", "https://consentor.example.com/api/items", "https://s.test/api/v1/consents-archive"])
      expect(isNoise(u), u).toBe(false);
  });

  it("a response whose items are purposes / vendors / consent records is consent data wherever it is served (keys, when the URL says nothing)", () => {
    const shape = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, "string"]));
    expect(isNoise("https://s.test/api/config", shape("id", "name", "purposes", "vendors"))).toBe(true);
    expect(isNoise("https://s.test/api/config", shape("id", "consentRequired", "purposeIds", "legIntPurposes"))).toBe(true);
    expect(isNoise("https://s.test/api/config", shape("vendor_id", "purposes", "policyUrl"))).toBe(true);
    // one word of the family alone is content: a vendor list of a procurement site, a recipe's cookies
    expect(isNoise("https://s.test/api/suppliers", shape("vendor_id", "vendor_name", "vendor_city"))).toBe(false);
    expect(isNoise("https://s.test/api/recipes", shape("cookie_name", "cookie_recipe", "flour"))).toBe(false);
    expect(isNoise("https://s.test/api/models", shape("id", "name", "price"))).toBe(false);
    expect(isNoise("https://s.test/api/models")).toBe(false);
  });
});

describe("couldBeJson", () => {
  it("images, fonts, video, audio, binaries, PDFs, archives and wasm are never the content a too-big response might hold — by content type or by file extension", () => {
    for (const [url, type] of [
      ["https://hf.test/x", "image/png"],
      ["https://hf.test/x", "Image/WEBP"],
      ["https://s.test/f", "font/woff2"],
      ["https://s.test/v", "video/mp4"],
      ["https://s.test/a", "audio/mpeg"],
      ["https://s.test/x", "application/octet-stream"],
      ["https://s.test/x", "application/pdf"],
      ["https://s.test/x", "application/zip"],
      ["https://s.test/x", "application/x-gzip"],
      ["https://s.test/x", "application/wasm"],
      ["https://s.test/pic.PNG?size=large", ""],
      ["https://s.test/a/b.mp4", "text/plain"],
      ["https://s.test/font.woff2", ""],
      ["https://s.test/doc.pdf", ""],
      ["https://s.test/a.wasm", ""],
    ] as const)
      expect(couldBeJson(url, type), `${url} ${type}`).toBe(false);
  });

  it("JSON, text, no content type and a JSON file served as a binary download could be JSON", () => {
    for (const [url, type] of [
      ["https://s.test/api/feed", "application/json"],
      ["https://s.test/api/feed", "application/json; charset=utf-8"],
      ["https://s.test/api/feed", "text/plain;charset=UTF-8"],
      ["https://s.test/api/feed", ""],
      ["https://s.test/api/feed", "text/html"],
      ["https://s3.test/data/models.json", "application/octet-stream"], // S3 and friends
      ["https://s3.test/data/rows.ndjson?x=1", "binary/octet-stream"],
      ["https://s.test/api/png/list", "application/json"], // a path word is not a file extension
    ] as const)
      expect(couldBeJson(url, type), `${url} ${type}`).toBe(true);
  });
});
