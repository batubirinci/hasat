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

  it("consent data by its items' keys: the IAB / TCF vocabulary exactly (purposes with vendors, a vendor's purposes with its legitimate-interest purposes, vendorId with purposeIds)", () => {
    const shape = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, "string"]));
    expect(isNoise("https://s.test/api/config", shape("id", "name", "purposes", "vendors"))).toBe(true);
    // a Global Vendor List entry
    expect(isNoise("https://s.test/api/gvl", shape("id", "name", "purposes", "legIntPurposes", "flexiblePurposes", "features", "policyUrl"))).toBe(true);
    expect(isNoise("https://s.test/api/gvl", shape("id", "specialPurposes", "specialFeatures"))).toBe(true);
    expect(isNoise("https://s.test/api/v2", shape("vendorId", "purposeIds", "name"))).toBe(true);
    expect(isNoise("https://s.test/api/v2", shape("VendorID", "consentPurposes"))).toBe(true);
  });

  it("…and nothing else: a ministry's expenses, a purchasing system, one word of the family, a recipe's cookies are content", () => {
    const shape = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, "string"]));
    for (const keys of [
      ["id", "vendor", "purpose", "amount"], // gov.test/api/expenses
      ["vendor_name", "purchase_purpose"],
      ["vendor", "consent_given"],
      ["vendor_id", "vendor_name", "vendor_city"],
      ["vendor_id", "purposes", "policyUrl"], // not the TCF's own keys
      ["id", "purposes"], // one of the pair
      ["id", "vendors"],
      ["consentRequired", "purposeIds"], // purposeIds without a vendorId
      ["vendorId", "name", "amount"],
      ["cookie_name", "cookie_recipe", "flour"],
      ["id", "name", "price"],
    ])
      expect(isNoise("https://s.test/api/items", shape(...keys)), keys.join()).toBe(false);
    expect(isNoise("https://s.test/api/models")).toBe(false);
  });

  it("a path, host or keys match never hides an endpoint that carries the page's own text (page_text_match 0.5 and up); a named vendor's host always hides", () => {
    const shape = { id: "number", purposes: "array", vendors: "array" };
    for (const u of ["https://gov.test/api/consents", "https://gov.test/api/gdpr", "https://gov.test/api/v1/cmp/products", "https://consent.acme.test/api/list", "https://cmp.acme.test/api/list", "https://gov.test/api/subscribe"]) {
      expect(isNoise(u, undefined, 0.49), u).toBe(true);
      expect(isNoise(u, undefined, 0.5), u).toBe(false);
      expect(isNoise(u), u).toBe(true); // no match figure: as before
      expect(isNoise(u, undefined, undefined), u).toBe(true);
    }
    expect(isNoise("https://gov.test/api/config", shape, 0.2)).toBe(true);
    expect(isNoise("https://gov.test/api/config", shape, 0.95)).toBe(false);
    for (const u of ["https://cdn.cookielaw.org/consent/1/1.json", "https://api.segment.io/v1/t", "https://www.google-analytics.com/collect"]) expect(isNoise(u, undefined, 0.95), u).toBe(true);
  });
});

describe("couldBeJson", () => {
  it("images, fonts, video, audio, PDFs, archives, wasm, pages, scripts, styles and protobuf are never the content a too-big response might hold — by content type or by file extension", () => {
    for (const [url, type] of [
      ["https://hf.test/x", "image/png"],
      ["https://hf.test/x", "Image/WEBP"],
      ["https://s.test/f", "font/woff2"],
      ["https://s.test/v", "video/mp4"],
      ["https://s.test/a", "audio/mpeg"],
      ["https://s.test/x", "application/pdf"],
      ["https://s.test/x", "application/zip"],
      ["https://s.test/x", "application/x-gzip"],
      ["https://s.test/x", "application/wasm"],
      ["https://s.test/x", "text/html; charset=utf-8"],
      ["https://s.test/x", "text/javascript"],
      ["https://s.test/x", "application/javascript"],
      ["https://s.test/x", "application/x-javascript"],
      ["https://s.test/x", "text/css"],
      ["https://s.test/x", "application/x-protobuf"],
      ["https://s.test/x", "application/protobuf"],
      ["https://s.test/pic.PNG?size=large", ""],
      ["https://s.test/a/b.mp4", "text/plain"],
      ["https://s.test/font.woff2", ""],
      ["https://s.test/doc.pdf", ""],
      ["https://s.test/a.wasm", ""],
      ["https://s.test/export.bin", "application/octet-stream"],
    ] as const)
      expect(couldBeJson(url, type), `${url} ${type}`).toBe(false);
  });

  it("a JSON content type wins over a media-looking file name (report.pdf, chart.png, export.bin served as application/json)", () => {
    for (const url of ["https://s.test/api/report.pdf", "https://s.test/chart.png?x=1", "https://s.test/export.bin"]) {
      expect(couldBeJson(url, "application/json"), url).toBe(true);
      expect(couldBeJson(url, "application/ld+json; charset=utf-8"), url).toBe(true);
    }
  });

  it("JSON, text, no content type, and a binary download with no media extension (S3, GCS: the default type of a JSON file) could be JSON", () => {
    for (const [url, type] of [
      ["https://s.test/api/feed", "application/json"],
      ["https://s.test/api/feed", "application/json; charset=utf-8"],
      ["https://s.test/api/feed", "text/plain;charset=UTF-8"],
      ["https://s.test/api/feed", ""],
      ["https://s3.test/data/models.json", "application/octet-stream"],
      ["https://s3.test/data/rows.ndjson?x=1", "binary/octet-stream"],
      ["https://s3.test/data/dump", "application/octet-stream"],
      ["https://s3.test/data/dump", "binary/octet-stream"],
      ["https://storage.test/bucket/object", ""],
      ["https://s.test/api/png/list", "application/json"], // a path word is not a file extension
    ] as const)
      expect(couldBeJson(url, type), `${url} ${type}`).toBe(true);
  });
});
