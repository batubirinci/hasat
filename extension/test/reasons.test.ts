// @vitest-environment node
// node, not jsdom: runJson needs AbortSignal.any, which jsdom lacks (Chrome has it since 116)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assessRow, DEFAULT_OPTIONS, DEFAULT_UNBLOCKER, failureReason, nextStep, pageReason, pageRow, REASONS, rowReason, siteDown, structuredNote, type PageInfo, type Reason, type RemoteJob, type Row } from "@hasat/shared";
import { getJson } from "../src/core/shopify";
import { frameCause } from "../src/sw/insecure";
import { runJson } from "../src/sw/json";
import { assertRobots, clearRobotsCache } from "../src/sw/robots";
import { assertOk, inject, waitLoaded } from "../src/sw/tabs";
import { blockedError } from "../src/sw/unblock";

// no real waits: robots.txt's retries and json's backoff pass at once
vi.mock("../src/core/pool", async (orig) => ({ ...(await orig<typeof import("../src/core/pool")>()), sleep: async () => {} }));

/** What a site answers: by URL (path and query), a robots.txt by origin; nothing = a network failure. */
let served: Record<string, () => Response> = {};
beforeEach(() => {
  clearRobotsCache();
  served = {};
  vi.stubGlobal("fetch", async (u: string) => {
    const url = new URL(u);
    const f = served[url.origin + url.pathname + url.search] ?? (url.pathname === "/robots.txt" ? () => new Response("", { status: 404 }) : undefined);
    if (!f) throw new TypeError("Failed to fetch");
    return f();
  });
});
afterEach(() => vi.unstubAllGlobals());

const at = "2026-10-26T12:00:00.000Z";
/** A page lane's row for a failure that threw (details, text, contacts, maps: pageRow over {_url, _error}). */
const failedPage = (error: string, page: PageInfo = {}) => pageRow({ _url: "https://a.test/p", _error: error }, "details", page, at);
const thrown = async (f: () => unknown) => {
  try {
    await f();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("did not throw");
};
const code = (row: Row, ctx = {}) => rowReason(row, ctx)?._reason;

describe("one code per failure: every row that is not ok has a _reason, its _status stays as it was", () => {
  it("robots.txt: a rule, robots.txt that did not answer, a site that answered nothing (the robots check of every lane)", async () => {
    served = { "https://r.test/robots.txt": () => new Response("User-agent: *\nDisallow: /private/") };
    const rule = failedPage(await thrown(() => assertRobots("https://r.test/private/x", true)));
    expect(rule).toMatchObject({ _status: "robots_disallowed" });
    expect(code(rule)).toBe("robots_disallowed");

    served = { "https://u.test/robots.txt": () => new Response("down", { status: 503 }) };
    const unreachable = failedPage(await thrown(() => assertRobots("https://u.test/x", true)));
    expect(unreachable).toMatchObject({ _status: "robots_disallowed", _error: expect.stringMatching(/^robots\.txt unreachable \(HTTP 503 on 3 tries\)/) });
    expect(code(unreachable)).toBe("robots_unreachable");

    served = {
      "https://gone.test/robots.txt": () => {
        throw new TypeError("Failed to fetch");
      },
    };
    const down = failedPage(await thrown(() => assertRobots("https://gone.test/x", true))); // robots.txt and the root fail alike
    expect(down._error).toBe(siteDown("gone.test", "Failed to fetch on 3 tries", "https://gone.test/", "Failed to fetch after 0 s"));
    expect(down).toMatchObject({ _status: "error" });
    expect(code(down)).toBe("site_unreachable");
  });

  it("an error page by its status (assertOk: details, text, contacts, maps, a list over several URLs)", async () => {
    const byStatus: [number, Reason][] = [
      [404, "not_found"],
      [410, "not_found"],
      [401, "login_required"],
      [429, "rate_limited"],
      [403, "http_error"],
      [400, "http_error"],
      [500, "http_error"],
      [503, "http_error"], // no Retry-After known to a page: the server is failing
    ];
    for (const [status, want] of byStatus) {
      const row = failedPage(await thrown(() => assertOk({ httpStatus: status })), { httpStatus: status });
      expect(row, String(status)).toMatchObject({ _status: "http_error", _http_status: status });
      expect(code(row), String(status)).toBe(want);
    }
    // a page that failed otherwise on a document that answered an error: its status decides
    expect(code(failedPage('page did not answer "extractPage" in 60 s', { httpStatus: 404 }))).toBe("not_found");
  });

  it("an error page Chrome showed for a URL that answers an error status (frameCause, e.g. an empty 404) is http_error, coded by the status, and names the page: the tab's may not be the row's", async () => {
    const byStatus: [number, Reason][] = [
      [404, "not_found"],
      [410, "not_found"],
      [401, "login_required"],
      [429, "rate_limited"],
      [403, "http_error"],
      [500, "http_error"],
    ];
    const later = "https://a.test/list?page=2"; // what the tab shows: a list's next page, not the row's _url (nor the run's)
    vi.stubGlobal("chrome", { scripting: { executeScript: async () => Promise.reject(new Error("Frame with ID 0 is showing error page")) }, tabs: { get: async () => ({ url: later }) } });
    for (const [status, want] of byStatus) {
      served = { [later]: () => new Response(null, { status }) };
      const error = await thrown(() => inject(1)); // inject asks frameCause about the tab's page; the page told nothing, so no _http_status
      expect(code(failedPage(error)), String(status)).toBe(want);
      expect(error).toBe(`HTTP ${status}: ${later}`); // the page that failed: the row's _url does not say it
      expect(failedPage(error), String(status)).toMatchObject({ _status: "http_error" }); // as assertOk's "HTTP 404"
    }
    expect(rowReason(failedPage(`HTTP 500: ${later}`))?._next).toBe("the server failed (HTTP 500): retry later");
  });

  it("a list URL whose later page was such an error page: its row is coded by the status its error starts with, not by the first page's _http_status on it; the next step points at the page the error names", async () => {
    const later = "https://a.test/list?page=2";
    vi.stubGlobal("chrome", { scripting: { executeScript: async () => Promise.reject(new Error("Frame with ID 0 is showing error page")) }, tabs: { get: async () => ({ url: later }) } });
    const rows: Row[] = [];
    for (const [status, want] of [
      [404, "not_found"],
      [429, "rate_limited"],
    ] as const) {
      served = { [later]: () => new Response(null, { status }) };
      const error = await thrown(() => inject(1));
      // the URL's own row, as remote.ts failed(url, page, error, "partial") makes it: page 1 answered 200 and gave rows, page 2 failed
      const row = { ...pageRow({ _source_url: "https://a.test/list", _error: error }, "details", { httpStatus: 200 }, at), _status: "partial" };
      rows.push(row);
      expect(row, String(status)).toMatchObject({ _error: `HTTP ${status}: ${later}`, _http_status: 200 });
      expect(code(row, { mode: "list" }), String(status)).toBe(want);
    }
    const page = "the page the error names does not exist (HTTP 404): check it";
    expect(rowReason(rows[0], { mode: "list" })?._next).toBe(page);
    const gone = String(rows[0]._error); // a list run whose page 2 failed: the run's error
    expect(nextStep(failureReason(gone), { browser: "headless", mode: "list", text: gone })).toBe(page);
    expect(nextStep("http_error", { mode: "list", text: `HTTP 400: ${later}` })).toBe("HTTP 400: check the page the error names and its parameters");
    // no page named: the row's or run's URL; json's "HTTP nnn: " is followed by the site's body, which never picks the words
    expect(nextStep("not_found", { text: "HTTP 404" })).toBe("the URL does not exist (HTTP 404): check it");
    expect(nextStep("not_found", { mode: "json", text: `HTTP 404: ${later}` })).toBe("the URL does not exist (HTTP 404): check it");
  });

  it("a crawl's start page says its cause after its own words: coded as that cause anywhere else (a page that hung, an error page's status)", async () => {
    const hung = 'could not load https://a.test/: page did not answer "links" in 60 s';
    expect(failureReason(hung)).toBe("timeout");
    const url = "https://a.test/";
    served = { [url]: () => new Response(null, { status: 500 }) };
    const crawl = `could not load ${url}: ${await frameCause(url)}`;
    expect(nextStep(failureReason(crawl), { text: crawl })).toBe("the server failed (HTTP 500): retry later");
    served = { [url]: () => new Response(null, { status: 404 }) };
    expect(failureReason(`could not load ${url}: ${await frameCause(url)}`)).toBe("not_found");
  });

  it("a Shopify store's 429 fails the run rate_limited, as json's does", async () => {
    served = { "https://shop.test/products.json": () => new Response("", { status: 429 }) };
    const e = await thrown(() => getJson("https://shop.test/products.json"));
    expect(e).toBe("rate limited by shop.test (HTTP 429) — raise delayMs");
    expect(failureReason(e)).toBe("rate_limited");
    expect(nextStep(failureReason(e), { mode: "shopify", text: e })).toBe("the site rate limits: wait a few minutes, then retry with a larger delay_ms or a lower concurrency");
  });

  it("a captcha or bot check the policy did not clear (blockedError, clearBlockers' blocked:<category>)", () => {
    const blocked: [string, Reason][] = [
      [blockedError({ category: "waf_challenge" }, DEFAULT_UNBLOCKER, 15_000), "waf_challenge"], // AWS WAF's check that did not pass in 15 s
      [blockedError({ category: "waf_challenge" }, { ...DEFAULT_UNBLOCKER, waf_challenge: "error" }, 0), "waf_challenge"],
      [blockedError({ category: "cloudflare_turnstile" }, DEFAULT_UNBLOCKER, 15_000), "waf_challenge"],
      [blockedError({ category: "custom_captcha", vendor: "aws_waf" }, DEFAULT_UNBLOCKER, 0), "captcha"], // AWS WAF's CAPTCHA: a person solves it
      [blockedError({ category: "recaptcha_v2" }, DEFAULT_UNBLOCKER, 0), "captcha"],
      [blockedError({ category: "hcaptcha" }, DEFAULT_UNBLOCKER, 0), "captcha"],
      [blockedError({ category: "datadome" }, DEFAULT_UNBLOCKER, 0), "captcha"],
      [blockedError({ category: "custom_captcha" }, DEFAULT_UNBLOCKER, 0), "captcha"],
      ["blocked:consent_banner", "error"], // an overlay the run's policy says to fail on
    ];
    for (const [error, want] of blocked) {
      const row = failedPage(error);
      expect(row, error).toMatchObject({ _status: "blocked" });
      expect(code(row), error).toBe(want);
    }
    expect(rowReason(failedPage("blocked:consent_banner"))?._next).toBe('the run\'s unblocker is set to fail pages showing the consent_banner overlay: ask the user before setting unblocker {consent_banner: "warn"}');
  });

  it("a page load that timed out (waitLoaded, and laneTabs' 2 tries)", async () => {
    vi.stubGlobal("chrome", { tabs: { get: async () => ({ status: "loading", url: "x" }) } });
    const row = failedPage(await thrown(() => waitLoaded(1, 1)));
    expect(row).toMatchObject({ _status: "error", _error: expect.stringMatching(/^page load timeout after 0\.001 s — pass timeout_seconds/) });
    expect(code(row)).toBe("timeout");
    expect(code(failedPage("page load timeout after 2 tries of 30 s each — pass timeout_seconds (up to 120) to wait longer"))).toBe("timeout");
  });

  it("a JSON, CSV or XML document read as a page (assessRow, a list's start page) is unsupported_format", () => {
    const doc = pageRow({ _url: "https://a.test/feed", text: "<rss/>", word_count: "300" }, "text", { contentType: "application/rss+xml" }, at);
    expect(doc).toMatchObject({ _status: "unsupported_format" });
    expect(code(doc)).toBe("unsupported_format");
    expect(failureReason(`https://a.test/api: ${structuredNote("application/json")}`)).toBe("unsupported_format"); // the list's run error
  });

  it("a page that loaded without the data is empty — the empty rows and the thin partial ones of every page kind; a sign-in wall is login_required", () => {
    const rows: Row[] = [
      pageRow({ _url: "u", text: "", word_count: "0" }, "text", {}, at),
      pageRow({ _url: "u", text: "a few words", word_count: "17" }, "text", { pageWords: 20 }, at), // partial: the page shows little text
      pageRow({ _url: "u", text: "a few words", word_count: "17" }, "text", { pageWords: 900 }, at), // partial: the main block may be the wrong one
      pageRow({ _url: "u", title: "" }, "details", { embedded: { url_pattern: "embedded:ld_json/0", items_path: "$.itemListElement", count: 12 } }, at),
      pageRow({ _url: "u", name: "" }, "maps", {}, at),
    ];
    expect(rows.map((r) => r._status)).toEqual(["empty", "partial", "partial", "empty", "empty"]);
    expect(rows.map((r) => code(r))).toEqual(["empty", "empty", "empty", "empty", "empty"]);
    expect(rowReason(rows[3])?._next).toBe("the page embeds its data: run scrape mode api with the url_pattern and items_path given");
    // the next step by mode: a page of text or details, a Maps place
    expect(rowReason(rows[0], { mode: "text" })?._next).toBe('the page loaded without the data: check the URL; a sign-in or paywall page needs browser: "chrome" (their own Chrome), with the user\'s consent');
    expect(rowReason(rows[4], { mode: "maps" })?._next).toBe("the place did not load (or Google showed a captcha): wait a few minutes, then run the failed places again");
    // a list over several URLs: the run stopped at a sign-in wall after some rows of this page
    expect(code({ _source_url: "u", _status: "partial", _warning: "pagination stopped at a sign-in wall (login_required): the site shows more only to a signed-in user" })).toBe("login_required");
    // …and a page whose own list has other columns than the run's: read with the first page's, it is better scraped on its own
    expect(rowReason({ _source_url: "u", _status: "partial", _warning: "this page's list has other columns (here: p, em; the run's: a, url) — read with the first page's; cells may be empty or shifted: scrape it on its own" })).toEqual({
      _reason: "error",
      _next: "this page has another layout than the first page: scrape it on its own (detect_lists on it, then scrape with its item)",
    });
  });

  it("healthy rows and rows of no status of ours get none; images' failed pages (an _error, no _status) do", () => {
    expect(rowReason(pageRow({ _url: "u", text: "x", word_count: "300" }, "text", {}, at))).toBeUndefined();
    expect(rowReason({ t: "a list row" })).toBeUndefined();
    expect(rowReason({ id: "1", _status: "gone", _error: "the site's own column" })).toBeUndefined();
    expect(rowReason({ id: "1", _error: "a list's data column" })).toBeUndefined();
    expect(rowReason({ _url: "u", _error: "HTTP 404" }, { mode: "images" })).toEqual({ _reason: "not_found", _next: "the URL does not exist (HTTP 404): check it" });
    expect(assessRow({ _url: "u", _error: "boom" }, "details")).toEqual({ _status: "error" }); // assessRow itself is unchanged
  });
});

describe("a row on a bot-check or block page: the page's own facts (title, AWS WAF) decide its _reason, carried in the row; _status stays", () => {
  it("a thin page of a 200 bot check (Amazon, Walmart, Imperva), a 503 Just a moment: waf_challenge, not empty or http_error", () => {
    for (const title of ["Robot Check", "Robot or human?", "Pardon Our Interruption"]) {
      const row = pageRow({ _url: "u", text: "Enter the characters you see below", word_count: "6" }, "text", { httpStatus: 200, title, pageWords: 8 }, at);
      expect(row, title).toMatchObject({ _status: "partial", _reason: "waf_challenge" });
      expect(rowReason(row), title).toMatchObject({ _reason: "waf_challenge" }); // the daemon keeps it and adds _next
    }
    const cf = pageRow({ _url: "u", _error: "HTTP 503" }, "details", { httpStatus: 503, title: "Just a moment..." }, at);
    expect(cf).toMatchObject({ _status: "http_error", _reason: "waf_challenge" });
    expect(rowReason(cf)?._next).toBe('a bot check did not let this browser through: retry later, or with the user\'s consent use browser: "chrome" (their own Chrome)');
    const aws = pageRow({ _url: "u", text: "", word_count: "0" }, "text", { httpStatus: 202, title: "", challenge: "waf_challenge" }, at);
    expect(aws).toMatchObject({ _status: "empty", _reason: "waf_challenge" });
    // a refusal page without a status (from the cache) is a refusal; with an error status the status decides as before
    expect(pageRow({ _url: "u", title: "" }, "details", { title: "Access Denied" }, at)).toMatchObject({ _status: "empty", _reason: "http_error" });
    expect(pageRow({ _url: "u", _error: "HTTP 404" }, "details", { httpStatus: 404, title: "Just a moment..." }, at)).toMatchObject({ _reason: "not_found" });
  });

  it("Hasat's own error words still win (a captcha, robots.txt); a healthy page or one that only shares a title gets none", () => {
    expect(pageRow({ _url: "u", _error: "blocked:recaptcha_v2" }, "details", { httpStatus: 403, title: "Just a moment..." }, at)).not.toHaveProperty("_reason");
    expect(code(pageRow({ _url: "u", _error: "blocked:recaptcha_v2" }, "details", { httpStatus: 403, title: "Just a moment..." }, at))).toBe("captcha");
    expect(pageRow({ _url: "u", text: "x", word_count: "300" }, "text", { httpStatus: 200, title: "Robot Check" }, at)).not.toHaveProperty("_reason"); // ok: none
    expect(pageRow({ _url: "u", text: "", word_count: "0" }, "text", { httpStatus: 200, title: "Access Denied" }, at)).not.toHaveProperty("_reason"); // a page of its own may be titled so
    expect(pageRow({ _url: "u", text: "", word_count: "0" }, "text", { httpStatus: 200, title: "Shop" }, at)).not.toHaveProperty("_reason");
  });

  it("a _reason that is no code is not kept", () => {
    expect(rowReason({ _url: "u", _status: "empty", _reason: "made up", _warning: "nothing found on the page" })?._reason).toBe("empty");
  });
});

describe("the reviewer's strings: a site's text never picks the code — the HTTP status first, then only Hasat's own words at the start", () => {
  const table: [string, Reason, number?][] = [
    // json errors are "HTTP nnn: <the start of the body>"
    ["HTTP 404: blocked:login_required", "not_found", 404],
    ['HTTP 400: {"error":"robots.txt disallows this"}', "http_error", 400],
    ["HTTP 404: please wait 99999 s (Retry-After)", "not_found", 404],
    ["HTTP 403: the site looks down or blocks this network", "http_error", 403],
    ["HTTP 500: this URL returns JSON — use scrape mode json", "http_error", 500],
    ["HTTP 503 after 3 tries, 14.0 s waited: Service Unavailable", "rate_limited", 503],
    ["HTTP 503: Service Unavailable", "http_error", 503],
    ["HTTP 429: a.test asks to wait 120 s (Retry-After) — try again later", "rate_limited", 429],
    ["a.test asks to wait 120 s (Retry-After) — try again later", "rate_limited"],
    ["HTTP 408", "timeout", 408],
    ["HTTP 999", "http_error", 999],
    ['page did not answer "extractPage" in 60 s', "timeout"],
    // the captcha solver
    ["captcha solver (2captcha): ERROR_ZERO_BALANCE", "captcha"],
    ["captcha solver (capsolver): no answer within 120 s", "captcha"],
    ["captcha solver: the tab navigated away during the solve", "captcha"],
    // the call needs a change, not a page
    ["list li..x not found on page: li..x is not a valid css selector", "error"],
    ["list ul.grid not found on page: that is the container of candidate 0; its item is li.card (8 items)", "error"],
    ["no rows: no JSON response matched url_pattern https://a.test/api — the page called nothing; capture_api lists them", "error"],
    ["join[0] (run r1): unknown column id", "error"],
    ["https://a.test is not a Shopify store as far as Hasat can tell: /meta.json HTTP 404 — the store may block it, or it is not Shopify", "error"],
    // and still empty: the page lacks the list
    ["list li.card not found on page; call detect_lists again", "empty"],
    ["No list #0 on https://a.test (found 0). Call detect_lists to see the candidates.", "empty"],
  ];
  it.each(table)("%s → %s", (text, want, http) => {
    expect(failureReason(text, http)).toBe(want);
  });

  it("_next: no wait a body named, no retry of a paid solve or of a call that needs a change", () => {
    const next = (error: string, http?: number, status = "http_error") => rowReason({ _source_url: "u", _status: status, _error: error, ...(http ? { _http_status: http } : {}) }, { mode: "json" })!._next;
    expect(next("HTTP 404: please wait 99999 s (Retry-After)", 404)).toBe("the URL does not exist (HTTP 404): check it");
    expect(next("HTTP 429: please wait 99999 s (Retry-After)", 429)).toBe("the site rate limits: wait a few minutes, then retry with a larger delay_ms or a lower concurrency");
    const solver = next("captcha solver (2captcha): no answer within 120 s", undefined, "error");
    expect(solver).not.toMatch(/retry/);
    expect(solver).toContain("with the user's consent");
    for (const e of ["no rows: filter $.x kept none of the items at $.data", "join[0] (run r1): unknown column id", "list ul.grid not found on page: that is the container of candidate 0; its item is li.card (8 items)"])
      expect(nextStep(failureReason(e), { text: e })).toBe("the call needs a change, not a retry: do what the error says");
  });
});

describe("json mode's rows (runJson): the same codes for what a fetch meets", () => {
  type Job = Extract<RemoteJob, { mode: "json" }>;
  const job = (urls: string[], retries = 0): Job => ({ mode: "json", requests: urls.map((url) => ({ url })), json: { retries }, respectRobots: true, options: { ...DEFAULT_OPTIONS, delayMs: 0, concurrency: 1 } });
  const run = async (j: Job) => {
    const rows: Row[] = [];
    await runJson(j, { rows: async (r, start) => void rows.splice(start, r.length, ...r), progress: () => {} }, new AbortController().signal);
    return rows;
  };
  const answer = (status: number, body = "{}", headers: Record<string, string> = {}) => () => new Response(body, { status, headers: { "content-type": "application/json", ...headers } });

  it("one URL per failure source", async () => {
    const cases: [string, () => Response, Reason][] = [
      ["https://j.test/missing", answer(404, '{"error":"no such model"}'), "not_found"],
      ["https://j.test/gone", answer(410), "not_found"],
      ["https://j.test/private", answer(401), "login_required"],
      ["https://j.test/forbidden", answer(403), "http_error"],
      ["https://j.test/bad?slug=", answer(400, '{"error":"permaslug is required"}'), "http_error"],
      ["https://j.test/broken", answer(500), "http_error"],
      ["https://j.test/limited", answer(429, "error code: 1015"), "rate_limited"],
      ["https://w.test/data", answer(202, "<html></html>", { "x-amzn-waf-action": "challenge" }), "waf_challenge"],
      ["https://j.test/page", () => new Response("<!doctype html><html><body>hi</body></html>", { headers: { "content-type": "text/html" } }), "unsupported_format"],
      ["https://j.test/none", answer(200, '{"data": []}'), "empty"],
      ["https://j.test/slow", () => Promise.reject(new DOMException("signal timed out", "TimeoutError")) as unknown as Response, "timeout"],
    ];
    served = Object.fromEntries(cases.map(([u, f]) => [u, f]));
    served["https://no.test/robots.txt"] = () => new Response("User-agent: *\nDisallow: /");
    const rows = await run(job([...cases.map(([u]) => u), "https://j.test/unserved", "https://no.test/x"]));
    expect(rows.map((r) => [r._source_url, code(r, { mode: "json" })])).toEqual([...cases.map(([u, , want]) => [u, want]), ["https://j.test/unserved", "error"], ["https://no.test/x", "robots_disallowed"]]);
    expect(rows.map((r) => r._status)).toEqual(["http_error", "http_error", "http_error", "http_error", "http_error", "http_error", "http_error", "blocked", "unsupported_format", "empty", "error", "error", "robots_disallowed"]);
    expect(rowReason(rows[7], { mode: "json" })?._next).toBe('a fetch cannot pass the bot check: open a page of the site first (scrape mode text on it), then retry; or, with the user\'s consent, browser: "chrome"');
    expect(rowReason(rows[9], { mode: "json" })?._next).toBe("the response had no items to keep: check the URL's parameters, json.items_path and json.filter (_warning says which)");
    expect(rows[11]).toMatchObject({ _error: "network: Failed to fetch" }); // a network failure: worth one more try
    expect(rowReason(rows[11], { mode: "json" })?._next).toBe("see the error: retry once; if it fails again, tell the user what it says");
  });

  it("a Retry-After too long to wait and the breaker are rate_limited; _next says how long when the site said", async () => {
    served = { "https://slow.test/a": answer(429, "", { "retry-after": "120" }) };
    const [asked] = await run(job(["https://slow.test/a"]));
    expect(asked).toMatchObject({ _status: "http_error", _error: expect.stringContaining("asks to wait 120 s (Retry-After)") });
    expect(rowReason(asked, { mode: "json" })).toEqual({ _reason: "rate_limited", _next: "the site rate limits: wait 120 s (its Retry-After), then retry with a larger delay_ms or a lower concurrency" });

    const urls = [1, 2, 3, 4].map((n) => `https://busy.test/${n}`);
    served = Object.fromEntries(urls.map((u) => [u, answer(429, "error code: 1015")]));
    const rows = await run(job(urls));
    expect(rows[3]).toMatchObject({ _status: "error", _error: expect.stringMatching(/^stopped: busy\.test kept answering 429/) }); // never sent
    expect(rows.map((r) => code(r, { mode: "json" }))).toEqual(["rate_limited", "rate_limited", "rate_limited", "rate_limited"]);
    expect(rowReason(rows[3], { mode: "json" })?._next).toBe("the site rate limits: wait a few minutes, then retry with a larger delay_ms or a lower concurrency");
  });

  it("a CSV read with a caveat: its first row is partial but an item — no _reason", async () => {
    served = { "https://c.test/x.csv": () => new Response('a,b\n1,"open', { headers: { "content-type": "text/csv" } }) };
    const [row] = await run(job(["https://c.test/x.csv"]));
    expect(row).toMatchObject({ a: "1", _status: "partial", _warning: expect.stringContaining("open quote") });
    expect(rowReason(row, { mode: "json" })).toBeUndefined();
  });
});

describe("detect_lists' and capture_api's page: the same codes from what the page was", () => {
  it("a document, a bot check, an error status or a block page; a page that looks fine has none", () => {
    const pages: [Parameters<typeof pageReason>[0], Reason | undefined][] = [
      [{ status: 200, contentType: "application/json" }, "unsupported_format"],
      [{ status: 200, contentType: "text/plain", sniffed: "XML" }, "unsupported_format"],
      [{ status: 202, challenge: "waf_challenge" }, "waf_challenge"],
      [{ status: 403, title: "Just a moment..." }, "waf_challenge"],
      [{ status: 200, title: "Just a moment..." }, "waf_challenge"],
      [{ status: 404, title: "Not found" }, "not_found"],
      [{ status: 410 }, "not_found"],
      [{ status: 401 }, "login_required"],
      [{ status: 429 }, "rate_limited"],
      [{ status: 403, title: "Access Denied" }, "http_error"],
      [{ status: 500 }, "http_error"],
      [{ title: "Access Denied" }, "http_error"], // a block page from the cache: no status
      [{ status: 200, title: "Access Denied" }, undefined], // a page that loaded may be titled so
      [{ status: 200, title: "Shop" }, undefined],
      [{}, undefined],
      // what the extension saw on the page besides its status: a captcha still guarding it, a sign-in wall
      [{ status: 200, title: "Shop", captcha: "recaptcha_v2" }, "captcha"],
      [{ status: 200, captcha: "hcaptcha" }, "captcha"],
      [{ status: 200, captcha: "datadome" }, "captcha"],
      [{ status: 200, captcha: "custom_captcha" }, "captcha"],
      [{ status: 200, captcha: "cloudflare_turnstile" }, "waf_challenge"],
      [{ status: 200, title: "Sign in", wall: true }, "login_required"],
      [{ status: 404, wall: true }, "not_found"], // the status first
    ];
    for (const [p, want] of pages) expect(pageReason(p), JSON.stringify(p)).toBe(want);
  });
});

describe("_next: the safe next step, short (a cell of 200 characters is never cut)", () => {
  const texts: [Reason, Parameters<typeof nextStep>[1]][] = REASONS.flatMap((r) =>
    [
      {},
      { browser: "chrome" as const },
      { mode: "json" },
      { mode: "capture" },
      { mode: "detect" },
      { mode: "list" },
      { mode: "maps" },
      { http: 403 },
      { http: 999 },
      { http: 503 },
      { text: "blocked:age_verification" },
      { text: "captcha solver (2captcha): no answer within 120 s" },
      { text: "captcha solver (2captcha): no answer within 120 s", browser: "chrome" as const },
      { text: "no rows: filter $.x == 1 kept none of the items at $.data" },
      { text: "HTTP 404: https://a.test/list?page=2" },
    ].map((c) => [r, c] as [Reason, Parameters<typeof nextStep>[1]]),
  );
  it("every code has one, at most 200 characters", () => {
    for (const [r, c] of texts) {
      const t = nextStep(r, c);
      expect(t.length, `${r} ${JSON.stringify(c)}`).toBeGreaterThan(20);
      expect(t.length, `${r} ${JSON.stringify(c)}: ${t}`).toBeLessThanOrEqual(200);
    }
  });

  it("retry once only for a transient error; an https to http redirect is not one", () => {
    expect(nextStep("error", { text: "something unexpected broke" })).not.toContain("retry once");
    expect(nextStep("error", { text: "HTTP 503" })).toContain("retry once");
    expect(nextStep("error", { text: "https://q.test redirected to http://q.test/ (https to http); Chromium will not show that page" })).not.toContain("retry once");
  });

  it("retry once for what a second try may get past: a fetch that failed or ran out of time, an error page whose URL answers, a lost tab or page, the extension or daemon gone or busy; not a redirect", async () => {
    const retry = "see the error: retry once; if it fails again, tell the user what it says";
    served = {
      "https://ok.test/p": () => new Response("<html></html>"),
      "https://slow.test/p": () => {
        throw new DOMException("signal timed out", "TimeoutError"); // Chrome's words when frameCause's 4 s run out
      },
    };
    const pages = [
      await frameCause("https://ok.test/p"), // the error page's URL answers now
      await frameCause("https://down.test/p"), // Chrome's fetch cannot reach it either: it says so for a DNS or TLS error too (no cause named)
      await frameCause("https://slow.test/p"),
      "navigation did not start", // tabs.ts: a lane's tab stayed on the page before
      "No tab with id: 12.", // Chrome: the lane's tab was closed
      "the tab was closed while its bot check was waited for", // unblock.ts passChallenge: the same, during the wait
      "Tabs cannot be edited right now (user may be dragging a tab).", // Chrome, in the user's own: a tab dragged meanwhile
      "Could not establish connection. Receiving end does not exist.", // Chrome: the page went away before its content script answered
      "A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received", // or while it did
      "The page keeping the extension port is moved into back/forward cache, so the message channel is closed.", // or the tab went on to another page
      "Tab containing frame with ID 0 was removed.", // Chrome's executeScript (inject): the tab closed during the injection
      "Frame with ID 0 was removed.", // its page went away during it
      "Frame with ID 0 is not ready", // its page was not live yet (or had crashed)
      "the page did not settle", // unblock.ts clearBlockers: the page kept dropping its answers
    ];
    expect(pages.slice(0, 3)).toEqual(["https://ok.test/p: the browser showed an error page", "https://down.test/p: Failed to fetch", "https://slow.test/p: signal timed out"]);
    for (const e of pages) expect(rowReason(failedPage(e))?._next, e).toBe(retry);
    // the run errors of the daemon and the extension's bridge (run_next)
    const runs = [
      "browser extension disconnected",
      "browser extension disconnected while the run waited its turn",
      "queued for 10 minutes — the browser stayed busy",
      "busy: too many concurrent runs",
      "daemon restarted during the run", // store.ts recoverOrphans
      "run r1 did not end within 30 minutes — join it with a later call",
    ];
    for (const e of runs) expect(nextStep(failureReason(e), { text: e }), e).toBe(retry);
    // a redirect, named or hidden, is the same on a second try; so is a join's source that failed
    served = {
      "https://hid.test/p": () => ({ status: 0, type: "opaqueredirect", headers: new Headers() }) as Response,
      "https://moved.test/p": () => new Response(null, { status: 301, headers: { location: "/q" } }),
    };
    const lasting = [await frameCause("https://hid.test/p"), await frameCause("https://moved.test/p"), "run r1 ended failed — nothing to join"];
    expect(lasting.slice(0, 2)).toEqual(["https://hid.test/p redirected and the browser hid where", "https://moved.test/p redirected (301) to https://moved.test/q"]);
    for (const e of lasting) expect(nextStep(failureReason(e), { text: e }), e).toBe("see the error and tell the user what it says");
  });

  it("every next step that offers the user's Chrome or session asks the user's consent; robots.txt needs the user's permission; in the user's Chrome already, it says what to ask them", () => {
    for (const [r, c] of texts) {
      const t = nextStep(r, c);
      if (/browser: "chrome"|use_session/.test(t)) expect(t, `${r} ${JSON.stringify(c)}`).toContain("with the user's consent");
      if (/respect_robots: false/.test(t)) expect(t, `${r} ${JSON.stringify(c)}`).toMatch(/only (?:if the user gives permission|with the user's permission)/);
    }
    for (const r of ["captcha", "login_required"] as const) expect(nextStep(r)).toMatch(/with the user's consent.*browser: "chrome"/);
    expect(nextStep("login_required")).toContain("use_session: true");
    expect(nextStep("waf_challenge")).toBe('a bot check did not let this browser through: retry later, or with the user\'s consent use browser: "chrome" (their own Chrome)');
    expect(nextStep("waf_challenge", { browser: "chrome" })).not.toContain('browser: "chrome"');
    expect(nextStep("login_required", { browser: "chrome" })).toBe("the site shows this only to a signed-in user: ask the user to sign in in their Chrome, then retry");
    for (const r of ["robots_disallowed", "robots_unreachable"] as const) expect(nextStep(r)).toMatch(/respect_robots: false with robots_reason only if the user gives permission/);
    expect(nextStep("site_unreachable")).toBe("the site answered nothing (down, or blocking this network): retry later; if you know it is up, respect_robots: false with robots_reason, only with the user's permission");
    expect(nextStep("timeout")).toBe("it did not load or answer in time: retry; a larger timeout_seconds (up to 120) helps a slow page");
    expect(nextStep("http_error", { http: 403 })).toBe('the site refused this browser (HTTP 403): with the user\'s consent, try browser: "chrome" (their own Chrome)');
    expect(nextStep("http_error", { http: 999 })).toBe('the site refused this browser (HTTP 999): with the user\'s consent, try browser: "chrome" (their own Chrome)');
    expect(nextStep("http_error", { http: 503 })).toBe("the server failed (HTTP 503): retry later");
    expect(nextStep("http_error", { http: 400 })).toBe("HTTP 400: check the URL and its parameters");
    expect(nextStep("unsupported_format")).toBe("the URL is a JSON, CSV or XML document: read it with scrape mode json");
    expect(nextStep("unsupported_format", { mode: "json" })).toBe("not a JSON, CSV or XML document (or too large for json mode): read the page with scrape mode text or details");
    expect(nextStep("error", { text: "blocked:age_verification" })).toBe('the run\'s unblocker is set to fail pages showing the age_verification overlay: ask the user before setting unblocker {age_verification: "warn"}');
  });

  it("empty says where to look by where it was met; detect_lists' own empty answer never sends the agent back to detect_lists", () => {
    expect(nextStep("empty", { mode: "list" })).toBe("no list on the page: check the URL; detect_lists shows its lists, capture_api the data it loads as JSON");
    expect(nextStep("empty", { mode: "detect" })).toBe("the page loaded without a list: capture_api shows the data it loads as JSON; scrape mode text reads it as text");
    expect(nextStep("empty", { mode: "detect" })).not.toContain("detect_lists");
    for (const mode of ["text", "details", "contacts", undefined]) expect(nextStep("empty", { mode })).toBe('the page loaded without the data: check the URL; a sign-in or paywall page needs browser: "chrome" (their own Chrome), with the user\'s consent');
  });
});
