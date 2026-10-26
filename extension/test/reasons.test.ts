// @vitest-environment node
// node, not jsdom: runJson needs AbortSignal.any, which jsdom lacks (Chrome has it since 116)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assessRow, DEFAULT_OPTIONS, DEFAULT_UNBLOCKER, failureReason, nextStep, pageReason, pageRow, REASONS, rowReason, siteDown, structuredNote, type PageInfo, type Reason, type RemoteJob, type Row } from "@hasat/shared";
import { runJson } from "../src/sw/json";
import { assertRobots, clearRobotsCache } from "../src/sw/robots";
import { assertOk, waitLoaded } from "../src/sw/tabs";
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
    expect(rowReason(failedPage("blocked:consent_banner"))?._next).toBe('the run\'s unblocker fails pages showing a consent_banner: pass unblocker {consent_banner: "warn"} to go on past it');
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
    expect(rowReason(rows[7], { mode: "json" })?._next).toBe('a fetch cannot pass the bot check: open a page of the site first (scrape mode text on it), then retry; or browser: "chrome" (the user\'s own Chrome)');
    expect(rowReason(rows[9], { mode: "json" })?._next).toBe("the response had no items to keep: check the URL's parameters, json.items_path and json.filter (_warning says which)");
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

  it("a CSV read with a caveat (its first row partial) is an error, not empty: the data is there", async () => {
    served = { "https://c.test/x.csv": () => new Response('a,b\n1,"open', { headers: { "content-type": "text/csv" } }) };
    const [row] = await run(job(["https://c.test/x.csv"]));
    expect(row).toMatchObject({ _status: "partial", _warning: expect.stringContaining("open quote") });
    expect(code(row, { mode: "json" })).toBe("error");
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
    ];
    for (const [p, want] of pages) expect(pageReason(p), JSON.stringify(p)).toBe(want);
  });
});

describe("_next: the safe next step, short (a cell of 200 characters is never cut)", () => {
  const texts: [Reason, Parameters<typeof nextStep>[1]][] = REASONS.flatMap((r) =>
    [{}, { browser: "chrome" as const }, { mode: "json" }, { mode: "capture" }, { http: 403 }, { http: 503 }, { text: "blocked:age_verification" }].map((c) => [r, c] as [Reason, Parameters<typeof nextStep>[1]]),
  );
  it("every code has one, at most 200 characters", () => {
    for (const [r, c] of texts) {
      const t = nextStep(r, c);
      expect(t.length, `${r} ${JSON.stringify(c)}`).toBeGreaterThan(20);
      expect(t.length, `${r} ${JSON.stringify(c)}: ${t}`).toBeLessThanOrEqual(200);
    }
  });

  it("asks the user's consent for the user's Chrome and session, the user's permission for robots.txt; in the user's Chrome already, says what to ask them", () => {
    for (const r of ["captcha", "login_required"] as const) expect(nextStep(r)).toMatch(/with the user's consent.*browser: "chrome"/);
    expect(nextStep("login_required")).toContain("use_session: true");
    expect(nextStep("waf_challenge")).toBe('a bot check did not let this browser through: try browser: "chrome" (the user\'s own Chrome) or retry later');
    expect(nextStep("waf_challenge", { browser: "chrome" })).not.toContain('browser: "chrome"');
    expect(nextStep("login_required", { browser: "chrome" })).toBe("the site shows this only to a signed-in user: ask the user to sign in in their Chrome, then retry");
    for (const r of ["robots_disallowed", "robots_unreachable", "site_unreachable"] as const) expect(nextStep(r)).toMatch(/respect_robots: false with robots_reason only if the user gives permission/);
    expect(nextStep("timeout")).toBe("it did not load in time: retry with a larger timeout_seconds (up to 120)");
    expect(nextStep("http_error", { http: 403 })).toBe('the site refused this browser (HTTP 403): try browser: "chrome" (the user\'s own Chrome)');
    expect(nextStep("http_error", { http: 503 })).toBe("the server failed (HTTP 503): retry later");
    expect(nextStep("http_error", { http: 400 })).toBe("HTTP 400: check the URL and its parameters");
    expect(nextStep("unsupported_format")).toBe("the URL is a JSON, CSV or XML document: read it with scrape mode json");
    expect(nextStep("unsupported_format", { mode: "json" })).toBe("not a JSON, CSV or XML document (or too large for json mode): read the page with scrape mode text or details");
  });
});
