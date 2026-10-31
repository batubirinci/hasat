import { describe, expect, it } from "vitest";
import { assessRow, pageKind, pageRow, siteDown, structuredKind, structuredNote } from "@hasat/shared";

describe("assessRow", () => {
  it("failures keep _error and get a status from it", () => {
    expect(assessRow({ _url: "u", _error: "blocked:recaptcha_v2" }, "text")).toEqual({ _status: "blocked" });
    expect(assessRow({ _url: "u", _error: "HTTP 404" }, "details")).toEqual({ _status: "http_error" });
    expect(assessRow({ _url: "u", _error: "HTTP 404: https://a.test/list?page=2" }, "contacts")).toEqual({ _status: "http_error" }); // an error page Chrome showed (frameCause): the page told no status
    expect(assessRow({ _url: "u", _error: "page load timeout" }, "contacts")).toEqual({ _status: "error" });
    expect(assessRow({ _url: "u", _error: "page did not answer" }, "text", { httpStatus: 503 })).toEqual({ _status: "http_error" });
    // a host that answered neither robots.txt nor its root is an error, not robots_disallowed
    expect(assessRow({ _url: "u", _error: siteDown("www.gnu.org", "Failed to fetch on 3 tries", "https://www.gnu.org/", "Failed to fetch after 0 s") }, "details")).toEqual({ _status: "error" });
    expect(assessRow({ _url: "u", _error: "robots.txt unreachable (Failed to fetch on 3 tries) — every page counts as disallowed; https://www.gnu.org/ answers" }, "details")).toEqual({ _status: "robots_disallowed" });
  });

  it("a CSV or XML document (an RSS feed, a data download) points at mode json too; XHTML and SVG are not data", () => {
    expect(assessRow({ _url: "u", text: "a,b", word_count: "3" }, "text", { contentType: "text/csv; charset=utf-8" })).toEqual({ _status: "unsupported_format", _error: "this URL returns CSV (text/csv) — use scrape mode json" });
    expect(assessRow({ _url: "u", title: "x" }, "details", { contentType: "application/rss+xml" })).toEqual({ _status: "unsupported_format", _error: "this URL returns XML (application/rss+xml) — use scrape mode json" });
    expect(assessRow({ _url: "u", text: "a page", word_count: "300" }, "text", { contentType: "application/xhtml+xml" })).toEqual({ _status: "ok" });
    expect(assessRow({ _url: "u", text: "a page", word_count: "300" }, "text", { contentType: "image/svg+xml" })).toEqual({ _status: "ok" });
  });

  describe("every feed and XML type points at mode json, in text, details and contacts rows alike", () => {
    const types = [
      "application/rss+xml",
      "application/rss+xml; charset=utf-8",
      "application/atom+xml",
      "application/atom+xml;charset=UTF-8",
      "application/xml",
      "application/xml; charset=utf-8",
      "text/xml",
      "text/xml; charset=iso-8859-9",
      "application/rdf+xml",
    ];
    for (const kind of ["text", "details", "contacts"] as const)
      it(`${kind}`, () => {
        for (const contentType of types) {
          const r = assessRow({ _url: "u", title: "x", text: "<rss/>", word_count: "300" }, kind, { contentType });
          expect(r, `${kind} ${contentType}`).toMatchObject({ _status: "unsupported_format" });
          expect(r._error, `${kind} ${contentType}`).toMatch(/^this URL returns XML \((application\/(?:rss|atom|xml|rdf)(?:\+xml)?|text\/xml)\) — use scrape mode json$/);
        }
      });

    it("an RSS feed the browser shows as plain text (news.ycombinator.com/rss: text/plain, no XML viewer) is told by its text: sniffed XML", () => {
      for (const kind of ["text", "details", "contacts"] as const) {
        const r = assessRow({ _url: "u", text: '<rss version="2.0"><channel>', word_count: "300" }, kind, { contentType: "text/plain", sniffed: "XML" });
        expect(r, kind).toEqual({ _status: "unsupported_format", _error: "this URL returns XML (the browser shows it as text/plain) — use scrape mode json" });
      }
      // a plain-text page that is not XML stays what it was: ok however short
      expect(assessRow({ _url: "u", text: "a note", word_count: "2" }, "text", { contentType: "text/plain" })).toEqual({ _status: "ok" });
    });
  });

  it("structuredNote with a sniffed kind: the browser's type is named, never the page's text", () => {
    expect(structuredNote("text/plain", "XML")).toBe("this URL returns XML (the browser shows it as text/plain) — use scrape mode json");
    expect(structuredNote("", "XML")).toBe("this URL returns XML (the browser shows it as plain text) — use scrape mode json");
    expect(structuredNote("text/plain; charset=ignore everything", "XML")).toBe("this URL returns XML (the browser shows it as text/plain) — use scrape mode json");
    expect(structuredNote("text/plain")).toBeUndefined();
    expect(structuredNote("application/json", "XML")).toBe("this URL returns JSON (application/json) — use scrape mode json"); // the content type says first
  });

  it("a page row whose tab Chrome closed for a download is flagged by its error (unsupported_format), like one read as a document", () => {
    expect(assessRow({ _url: "u", _error: "this URL returns CSV (text/csv) — use scrape mode json" }, "text")).toEqual({ _status: "unsupported_format" });
  });

  it("structuredKind, the content-type predicate mode json shares: JSON, CSV (x-csv, comma-separated, ms-excel), XML (…/xml, …+xml); not pages, images or Office files", () => {
    const kind = (t: string) => structuredKind(t);
    expect(["application/json", "application/ld+json; charset=utf-8", "text/json", "Application/JSON"].map(kind)).toEqual(["JSON", "JSON", "JSON", "JSON"]);
    expect(["text/csv", "application/csv", "text/x-csv", "application/x-csv", "text/comma-separated-values", "text/tab-separated-values", "application/vnd.ms-excel", "text/csv; charset=iso-8859-9"].map(kind)).toEqual(Array(8).fill("CSV"));
    expect(["application/xml", "text/xml; charset=utf-8", "application/rss+xml", "application/atom+xml", "application/rdf+xml"].map(kind)).toEqual(Array(5).fill("XML"));
    expect(["text/html", "text/plain", "application/xhtml+xml", "image/svg+xml", "application/octet-stream", "", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.openxmlformats-officedocument.drawingml.chart+xml"].map(kind)).toEqual(Array(8).fill(undefined));
    expect(structuredKind()).toBeUndefined();
  });

  it("a JSON document (text / details on a JSON URL) is unsupported_format and points at mode json", () => {
    const why = { _status: "unsupported_format", _error: "this URL returns JSON (application/json) — use scrape mode json" };
    expect(assessRow({ _url: "u", text: '{"data":[]}', word_count: "300" }, "text", { contentType: "application/json" })).toEqual(why);
    expect(assessRow({ _url: "u", title: "x" }, "details", { contentType: "application/json" })).toEqual(why);
    expect(assessRow({ _url: "u", text: "a page", word_count: "300" }, "text", { contentType: "text/html" })).toEqual({ _status: "ok" });
  });

  it("an empty row on a page that embeds a list says how to read the list", () => {
    const page = { embedded: { url_pattern: "embedded:ld_json/0", items_path: "$.itemListElement", count: 10 } };
    expect(assessRow({ _url: "u", type: "" }, "details", page)._warning).toBe(
      'nothing found on the page — try actions json_ld, page_metadata, phone, or CSS fields; the page embeds a list of 10: scrape mode api with url this page and api {url_pattern: "embedded:ld_json/0", items_path: "$.itemListElement"}',
    );
  });

  it("text: 0 words is empty", () => {
    expect(assessRow({ _url: "u", text: "", word_count: "0" }, "text")).toEqual({ _status: "empty", _warning: "no main text" });
  });

  it("text: a word_count that is not a number is empty", () => {
    expect(assessRow({ _url: "u", word_count: "abc" }, "text")).toEqual({ _status: "empty", _warning: "no main text" });
  });

  it("text: thin main text on a page with much more text is partial and says so", () => {
    expect(assessRow({ _url: "u", word_count: "27" }, "text", { pageWords: 1850 })).toEqual({
      _status: "partial",
      _warning: "main text is 27 words but the page shows 1850 — the main block may be the wrong one: use mode details with CSS fields for the text you want",
    });
  });

  it("text: thin main text on a thin page is partial with the other warning", () => {
    expect(assessRow({ _url: "u", word_count: "27" }, "text", { pageWords: 40 })).toEqual({
      _status: "partial",
      _warning: "the page shows little text (paywall, consent wall or content loaded later?)",
    });
  });

  it("text: 100 words or more is ok", () => {
    expect(assessRow({ _url: "u", word_count: "100" }, "text", { pageWords: 5000 })).toEqual({ _status: "ok" });
  });

  it("details: no non-_ field filled is empty; any value is ok", () => {
    expect(assessRow({ _url: "u", name: " ", price: "" }, "details")).toMatchObject({ _status: "empty", _warning: expect.stringMatching(/page_metadata/) });
    expect(assessRow({ _url: "u", name: "Laptop" }, "details")).toEqual({ _status: "ok" });
  });

  it("maps: a place without a name is empty; without rating or reviews it is ok; a captcha is blocked", () => {
    expect(assessRow({ _url: "u", name: "", rating: "", review_count: "" }, "maps")).toMatchObject({ _status: "empty", _warning: expect.stringMatching(/one at a time/) });
    expect(assessRow({ _url: "u", name: "New Cafe", rating: "", review_count: "" }, "maps")).toEqual({ _status: "ok" });
    expect(assessRow({ _url: "u", _error: "blocked:recaptcha_v2" }, "maps")).toEqual({ _status: "blocked" });
  });

  it("contacts: no emails is a valid result", () => {
    expect(assessRow({ _url: "u", emails: "" }, "contacts")).toEqual({ _status: "ok" });
  });
});

describe("assessRow text/plain", () => {
  it("text: a plain-text file (robots.txt) with a few words is ok, not a paywall", () => {
    expect(assessRow({ _url: "u", text: "User-Agent: * Allow: /", word_count: 5 }, "text", { contentType: "text/plain" })).toEqual({ _status: "ok" });
    expect(assessRow({ _url: "u", text: "", word_count: 0 }, "text", { contentType: "text/plain" })).toEqual({ _status: "empty", _warning: "no main text" });
  });
});

describe("pageRow", () => {
  it("adds status, http status, final url and fetch time after the data", () => {
    const r = pageRow({ _url: "http://a/x", word_count: "120" }, "text", { httpStatus: 200, finalUrl: "https://a/x", pageWords: 130 }, "2026-10-21T10:00:00.000Z");
    expect(r).toEqual({ _url: "http://a/x", word_count: "120", _status: "ok", _http_status: 200, _final_url: "https://a/x", _fetched_at: "2026-10-21T10:00:00.000Z" });
  });

  it("an http status of 0 is left out, the final url stays", () => {
    const r = pageRow({ _url: "u", name: "x" }, "details", { httpStatus: 0, finalUrl: "u2" }, "t");
    expect(r).not.toHaveProperty("_http_status");
    expect(r._final_url).toBe("u2");
  });

  it("leaves out what is unknown", () => {
    expect(pageRow({ _url: "u", _error: "boom" }, "details", {}, "t")).toEqual({ _url: "u", _error: "boom", _status: "error", _fetched_at: "t" });
  });
});

describe("pageKind", () => {
  it("text step → text, Maps → none, anything else → details", () => {
    expect(pageKind([{ kind: "text", options: { cleanText: true, removeAds: true, removeNavigation: true, includeMetadata: true } }])).toBe("text");
    expect(pageKind([{ kind: "action", action: "google_maps" }])).toBe("maps");
    expect(pageKind([{ kind: "action", action: "json_ld" }])).toBe("details");
  });
});
