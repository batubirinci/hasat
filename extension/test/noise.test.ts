import { describe, expect, it } from "vitest";
import { couldBeJson, isNoise, leftBehind, registrableDomain } from "@hasat/shared";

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
      "https://cdn-cookieyes.com/client_data/0a1b2c/zdv7PAbX.json", // a vendor's CDN named with a dash, not a subdomain
      "https://directory.cookieyes.com/api/v1/ip",
    ])
      expect(isNoise(u), u).toBe(true);
    for (const u of ["https://mycookieyes.com/api/x", "https://cookieyes.com.evil.test/api/x"]) expect(isNoise(u), u).toBe(false);
    // a vendor's name after a dash is another site: only the CDNs listed by name (cdn-cookieyes.com, CookieScript's cookie-script.com) are the vendor's
    expect(isNoise("https://cdn.cookie-script.com/s/abc.json")).toBe(true);
    for (const u of ["https://api.market-segment.com/v1/items", "https://api.x-amplitude.com/data", "https://my-cookieyes.com/api/x", "https://shop.my-sentry.io/api/products"])
      for (const match of [undefined, 0, 0.9]) expect(isNoise(u, undefined, match), `${u} ${match}`).toBe(false);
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

describe("a vendor's own host is not plumbing on the vendor's own site", () => {
  it("registrableDomain: the last two labels, three under a country's second level (co.uk, com.au); an address or a single label as it is", () => {
    for (const [host, want] of [
      ["app.datadoghq.com", "datadoghq.com"],
      ["datadoghq.com", "datadoghq.com"],
      ["o12.ingest.sentry.io", "sentry.io"],
      ["www.example.co.uk", "example.co.uk"],
      ["shop.example.com.au", "example.com.au"],
      ["a.b.example.co.jp", "example.co.jp"],
      ["www.example.org.br", "example.org.br"],
      ["localhost", "localhost"],
      ["127.0.0.1", "127.0.0.1"],
      ["[::1]", "[::1]"],
      ["WWW.Example.COM", "example.com"],
    ] as const)
      expect(registrableDomain(host), host).toBe(want);
  });

  it("capturing a vendor's own dashboard or site: its endpoints stay (the host rule is skipped when the registrable domains are the same)", () => {
    for (const [endpoint, page] of [
      ["https://api.datadoghq.com/api/v1/dashboard", "app.datadoghq.com"],
      ["https://o123.ingest.sentry.io/api/1/envelope", "sentry.io"],
      ["https://us.posthog.com/api/projects", "us.posthog.com"],
      ["https://api.hubspot.com/crm/v3/objects", "app.hubspot.com"],
      ["https://app.launchdarkly.com/api/v2/flags", "app.launchdarkly.com"],
      ["https://geolocation.cookielaw.org/v1/geo", "www.cookielaw.org"],
    ] as const) {
      expect(isNoise(endpoint), endpoint).toBe(true); // on any other site
      expect(isNoise(endpoint, undefined, undefined, page), endpoint).toBe(false);
    }
  });

  it("on another site, the vendor's host is still hidden; a similar domain is not the same domain", () => {
    expect(isNoise("https://api.datadoghq.com/x", undefined, undefined, "shop.example.com")).toBe(true);
    expect(isNoise("https://api.datadoghq.com/x", undefined, undefined, "datadoghq.com.evil.test")).toBe(true);
    expect(isNoise("https://api.datadoghq.com/x", undefined, undefined, "notdatadoghq.com")).toBe(true);
    expect(isNoise("https://api.datadoghq.com/x", undefined, undefined, undefined)).toBe(true);
  });

  it("the path and keys rules still apply on the vendor's own site", () => {
    expect(isNoise("https://app.datadoghq.com/api/track", undefined, undefined, "app.datadoghq.com")).toBe(true);
    expect(isNoise("https://app.datadoghq.com/api/config", { id: "n", purposes: "a", vendors: "a" }, undefined, "app.datadoghq.com")).toBe(true);
    expect(isNoise("https://app.datadoghq.com/api/consents", undefined, 0.9, "app.datadoghq.com")).toBe(false); // and the page's-own-text exemption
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
      // the second line: what a content sniff could not settle
      ["https://s.test/a", "model/gltf-binary"],
      ["https://s.test/a", "model/vnd.usdz+zip"],
      ["https://s.test/a", "application/vnd.apple.mpegurl"],
      ["https://s.test/a", "audio/mpegurl"],
      ["https://s.test/a", "application/x-mpegURL"],
      ["https://s.test/a", "application/dash+xml"],
      ["https://s.test/a", "application/vnd.mapbox-vector-tile"],
      ["https://s.test/a", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
      ["https://s.test/a", "text/event-stream"],
      ["https://s.test/seg/42.m4s", "application/octet-stream"],
      ["https://s.test/live/index.m3u8", ""],
      ["https://s.test/manifest.mpd", ""],
      ["https://s.test/m/robot.glb", "application/octet-stream"],
      ["https://s.test/m/robot.gltf", ""],
      ["https://s.test/tiles/3/4/5.pbf", ""],
      ["https://s.test/tiles/3/4/5.mvt", "application/octet-stream"],
      ["https://s.test/data/t.parquet", "application/octet-stream"],
      ["https://s.test/data/t.xlsx", ""],
      ["https://s.test/stream/seg1.ts", "application/octet-stream"],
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

describe("leftBehind: the first byte of a big response decides when it could be read, couldBeJson when not", () => {
  it("a body that starts like JSON counts whatever its content type says (a >1 MB JSON served as text/html or text/javascript)", () => {
    for (const type of ["text/html", "text/javascript", "application/octet-stream", "image/png", ""]) expect(leftBehind({ url: "https://s.test/api/feed", content_type: type, jsonLike: true }), type).toBe(true);
    expect(leftBehind({ url: "https://s.test/big.mp4", content_type: "video/mp4", jsonLike: true })).toBe(true);
  });

  it("a body that starts like anything else never counts, whatever its URL and content type say (a signed CDN blob, an extensionless segment)", () => {
    for (const type of ["application/octet-stream", "binary/octet-stream", "", "application/json", "text/plain"]) expect(leftBehind({ url: "https://cdn.test/signed/9f8e7d?sig=abc", content_type: type, jsonLike: false }), type).toBe(false);
    expect(leftBehind({ url: "https://s.test/data.json", content_type: "application/json", jsonLike: false })).toBe(false);
  });

  it("a body that could not be read falls back on the URL and the content type: the pinned real case (an image/png on an extensionless URL) is still not content", () => {
    expect(leftBehind({ url: "https://huggingface.test/cdn/banner", content_type: "image/png" })).toBe(false);
    expect(leftBehind({ url: "https://s3.test/data/dump", content_type: "application/octet-stream" })).toBe(true);
    expect(leftBehind({ url: "https://s.test/api/feed", content_type: "application/json" })).toBe(true);
    expect(leftBehind({ url: "https://s.test/seg/1.m4s", content_type: "application/octet-stream" })).toBe(false);
  });
});
