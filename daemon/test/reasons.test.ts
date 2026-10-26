import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { siteDown, wafBlocked, type Row } from "@hasat/shared";
import { captureApi, detectLists, getRun, runRecipe, saveRecipe, scrape, type Deps } from "../src/api";
import type { Hub, HubConn, RunEvent } from "../src/hub";
import { openStore } from "../src/store";

/** A daemon whose browser (kind) sends these events for every run; hub overrides detect / request. */
function deps(events: RunEvent[], hub: object = {}, kind: "headless" | "chrome" = "headless"): Deps {
  const home = mkdtempSync(join(tmpdir(), "s61-reasons-"));
  const conn = { id: "c1", kind } as HubConn;
  const h = { run: (_c: HubConn, _id: string, _job: unknown, on: (e: RunEvent) => void) => setTimeout(() => events.forEach(on), 0), detect: async () => [], cancel: () => {}, pick: () => undefined, list: () => [{ id: "c1" }], ...hub } as unknown as Hub;
  return { cfg: { home, port: 0, token: "t", extensionDir: "" }, store: openStore(join(home, "t.db")), hub: h, instance: async () => conn };
}
const rowsThen = (rows: Row[], done: Partial<Extract<RunEvent, { type: "done" }>> = {}): RunEvent[] => [{ type: "rows", startIdx: 0, rows }, { type: "done", status: "completed", ...done }];
const robots = "robots.txt disallows /seo/x (Disallow: /seo/) — pass respect_robots: false to take responsibility";

describe("rows that are not ok carry _reason and _next; _status and quality stay as they were", () => {
  const pages: Row[] = [
    { _url: "https://a.test/ok", text: "x", word_count: 300, _status: "ok" },
    { _url: "https://a.test/thin", text: "x", word_count: 17, _status: "partial", _warning: "the page shows little text (paywall, consent wall or content loaded later?)" },
    { _url: "https://a.test/missing", _error: "HTTP 404", _status: "http_error", _http_status: 404 },
    { _url: "https://a.test/seo/x", _error: robots, _status: "robots_disallowed" },
    { _url: "https://a.test/waf", _error: wafBlocked(15), _status: "blocked" },
    { _url: "https://a.test/captcha", _error: "blocked:recaptcha_v2", _status: "blocked" },
  ];

  it("scrape and get_run: each failed page's code and next step, reasons counts them beside quality; a healthy row has none", async () => {
    const d = deps(rowsThen(pages));
    const r = await scrape(d, { mode: "text", urls: pages.map((p) => String(p._url)) });
    expect(r).toMatchObject({ status: "completed", quality: { ok: 1, partial: 1, http_error: 1, robots_disallowed: 1, blocked: 2 } });
    expect(r.reasons).toEqual({ empty: 1, not_found: 1, robots_disallowed: 1, waf_challenge: 1, captcha: 1 });
    expect(r.run_reason).toBeUndefined(); // the run has no error of its own
    const g = await getRun(d, { run_id: r.run_id, limit: 10 });
    expect(g.reasons).toEqual(r.reasons);
    expect(g.rows.map((x) => x._reason)).toEqual([undefined, "empty", "not_found", "robots_disallowed", "waf_challenge", "captcha"]);
    expect(g.rows.map((x) => x._status)).toEqual(pages.map((p) => p._status));
    expect(g.rows[0]._next).toBeUndefined();
    expect(g.rows[2]).toMatchObject({ _error: "HTTP 404", _next: "the URL does not exist (HTTP 404): check it" });
    expect(g.rows[4]._next).toBe('a bot check did not let this browser through: retry later, or with the user\'s consent use browser: "chrome" (their own Chrome)');
    expect(g.columns).toEqual(expect.arrayContaining(["_reason", "_next"]));
  });

  it("the run's browser shapes the next step: in the user's Chrome already, it says what to ask the user", async () => {
    const d = deps(rowsThen([pages[5]]), {}, "chrome");
    const r = await scrape(d, { mode: "text", urls: ["https://a.test/captcha"], browser: "chrome" });
    expect(r.rows[0]).toMatchObject({ _reason: "captcha", _next: "a captcha needs a person: ask the user to solve it in their Chrome, then retry" });
  });

  it("run_recipe answers the same", async () => {
    const d = deps(rowsThen(pages.slice(0, 3)));
    const { recipe } = saveRecipe(d, { name: "Pages", mode: "text", start: { urls: ["https://a.test/ok", "https://a.test/thin", "https://a.test/missing"] }, key: "_url" });
    const r = await runRecipe(d, { id: recipe.id });
    expect(r).toMatchObject({ quality: { ok: 1, partial: 1, http_error: 1 }, reasons: { empty: 1, not_found: 1 } });
  });

  it("json: failed and empty URLs get one, items none; a run of only healthy rows has no reasons", async () => {
    const rows: Row[] = [
      { slug: "a", v: 1, _source_url: "https://a.test/s?slug=a" },
      { slug: "b", _source_url: "https://a.test/s?slug=b", _status: "http_error", _error: "HTTP 429: busy.test asks to wait 120 s (Retry-After) — try again later", _http_status: 429 },
      { slug: "c", _source_url: "https://a.test/s?slug=c", _status: "empty", _warning: "0 items at $.data" },
    ];
    const r = await scrape(deps(rowsThen(rows)), { mode: "json", url: "https://a.test/s?slug=a" });
    expect(r.reasons).toEqual({ rate_limited: 1, empty: 1 });
    expect(r.rows[1]._next).toBe("the site rate limits: wait 120 s (its Retry-After), then retry with a larger delay_ms or a lower concurrency");
    expect(r.rows[2]._next).toContain("json.items_path");
    expect(r.rows[0]._reason ?? null).toBeNull(); // cleaned: a json run's missing cell is null
    const healthy = await scrape(deps(rowsThen([rows[0]])), { mode: "json", url: "https://a.test/s?slug=a" });
    expect(healthy.reasons).toBeUndefined();
    expect(healthy.columns).not.toContain("_reason");
  });

  it("images: a failed page is an _error row without _status, and gets one; a list's own _error / _status columns get none", async () => {
    const img = await scrape(deps(rowsThen([{ _url: "https://a.test/g", _error: "page load timeout after 2 tries of 30 s each — pass timeout_seconds (up to 120) to wait longer" }])), { mode: "images", urls: ["https://a.test/g"] });
    expect(img.rows[0]).toMatchObject({ _reason: "timeout", _next: "it did not load or answer in time: retry; a larger timeout_seconds (up to 120) helps a slow page" });
    const list = await scrape(deps(rowsThen([{ id: "1", _error: "x", _status: "gone" }, { id: "2", _error: "y" }])), { url: "https://a.test" });
    expect(list.reasons).toBeUndefined();
    expect(list.columns).not.toContain("_reason");
  });

  it("a list over several pages: every page's own row has one; reasons counts them as quality counts the pages", async () => {
    const urls = ["https://a.test/1", "https://a.test/2", "https://a.test/seo/x", "https://a.test/4"];
    const rows: Row[] = [
      { _source_url: urls[0], t: "a" },
      { _source_url: urls[1], _error: "list div.card not found on page; call detect_lists again", _status: "empty", _http_status: 200 },
      { _source_url: urls[2], _error: robots, _status: "robots_disallowed" },
      { _source_url: urls[3], _error: siteDown("a.test", "Failed to fetch on 3 tries", "https://a.test/", "Failed to fetch after 0 s"), _status: "error" },
    ];
    const r = await scrape(deps(rowsThen(rows)), { urls, item: "div.card" });
    expect(r).toMatchObject({ quality: { ok: 1, empty: 1, robots_disallowed: 1, error: 1 }, reasons: { empty: 1, robots_disallowed: 1, site_unreachable: 1 } });
    expect(r.rows[0]._reason ?? "").toBe(""); // cleaning gives a data row the column, empty
  });
});

describe("a _reason the extension carries (what the page showed: a bot-check title, AWS WAF) is kept; the daemon adds _next", () => {
  it("a thin text page of a 200 Robot Check: waf_challenge with its next step, counted in reasons; _status stays partial", async () => {
    const row: Row = { _url: "https://a.test/p", text: "x", word_count: 6, _status: "partial", _warning: "the page shows little text (paywall, consent wall or content loaded later?)", _reason: "waf_challenge", _http_status: 200 };
    const r = await scrape(deps(rowsThen([row])), { mode: "text", urls: ["https://a.test/p"] });
    expect(r.rows[0]).toMatchObject({ _status: "partial", _reason: "waf_challenge", _next: expect.stringContaining('browser: "chrome"') });
    expect(r).toMatchObject({ quality: { partial: 1 }, reasons: { waf_challenge: 1 } });
  });
});

describe("agent-given fields cannot be named like Hasat's own columns (_status, _reason, _next…)", () => {
  it("fields, fields_add, json.fields and api.fields refuse a name that starts with _", async () => {
    const d = deps([]);
    const say = /a column name may not start with _ \(those are Hasat's own columns/;
    await expect(scrape(d, { url: "https://a.test", fields: [{ name: "_status", css: ".x" }] })).rejects.toThrow(say);
    await expect(scrape(d, { url: "https://a.test", fields_add: [{ name: "_reason", css: ".x" }] })).rejects.toThrow(say);
    await expect(scrape(d, { mode: "json", url: "https://a.test/x.json", json: { fields: [{ name: "_next", path: "$.a" }] } })).rejects.toThrow(say);
    await expect(scrape(d, { mode: "api", url: "https://a.test", api: { url_pattern: "https://a.test/api", items_path: "$.data", fields: [{ name: "_status", path: "$.a" }] } })).rejects.toThrow(say);
    expect(() => saveRecipe(d, { name: "x", mode: "list", start: { urls: ["https://a.test"] }, item: "li", fields: [{ name: "_reason", css: ".x" }] })).toThrow(say);
  });
});

describe("a run that failed as a whole says why in run_reason and run_next", () => {
  it("a single-page list run on a disallowed page", async () => {
    const r = await scrape(deps([{ type: "done", status: "failed", error: robots }]), { url: "https://a.test/seo/" });
    expect(r).toMatchObject({ status: "failed", error: robots, run_reason: "robots_disallowed", run_next: expect.stringContaining("respect_robots: false with robots_reason only if the user gives permission") });
  });

  it("a list run behind AWS WAF's check, one that timed out, one with no such list", async () => {
    const at = async (error: string) => scrape(deps([{ type: "done", status: "failed", error }]), { url: "https://a.test/list" });
    expect(await at(wafBlocked(15))).toMatchObject({ run_reason: "waf_challenge", run_next: expect.stringContaining('browser: "chrome"') });
    expect(await at("page load timeout after 30 s — pass timeout_seconds (up to 120) to wait longer")).toMatchObject({ run_reason: "timeout" });
    expect(await at("No list #0 on https://a.test/list (found 0). Call detect_lists to see the candidates.")).toMatchObject({ run_reason: "empty" });
    expect(await at("https://a.test/list: this URL returns JSON (application/json) — use scrape mode json")).toMatchObject({ run_reason: "unsupported_format", run_next: "the URL is a JSON, CSV or XML document: read it with scrape mode json" });
  });

  it("a page run of only failed pages takes its first page's error, and its code", async () => {
    const rows: Row[] = [{ _url: "a", _error: "HTTP 404", _status: "http_error", _http_status: 404 }];
    expect(await scrape(deps(rowsThen(rows)), { mode: "text", urls: ["https://a.test/a"] })).toMatchObject({ status: "failed", error: "HTTP 404", run_reason: "not_found" });
  });

  it("a list run that stopped at a sign-in wall is login_required, completed or not", async () => {
    const r = await scrape(deps(rowsThen([{ t: "a" }], { stopReason: "login_required" })), { url: "https://a.test/wall" });
    expect(r).toMatchObject({ status: "completed", run_reason: "login_required", run_next: expect.stringContaining("with the user's consent") });
  });

  it("a run without an error has none", async () => {
    const r = await scrape(deps(rowsThen([{ a: "1" }])), { url: "https://a.test" });
    expect(r.run_reason).toBeUndefined();
    expect(r.run_next).toBeUndefined();
  });
});

describe("detect_lists and capture_api answer reason and next from the same set", () => {
  const detect = (reply: unknown) => deps([], { detect: async () => reply });
  const candidate = { index: 0, item: "li.x", container: "ul", count: 5, fields: ["a"], sample: [{ a: "1" }] };

  it("detect_lists: a bot check, an error page, a document; no list on a page that loaded is empty; lists on a healthy page have none", async () => {
    const waf = await detectLists(detect({ candidates: [], page: { status: 202, title: "", challenge: "waf_challenge" } }), { url: "https://a.test/s" });
    expect(waf).toMatchObject({ candidates: [], reason: "waf_challenge", next: 'a bot check did not let this browser through: retry later, or with the user\'s consent use browser: "chrome" (their own Chrome)' });
    expect(waf.hint).toContain("the site's bot check (AWS WAF)"); // the hint stays
    expect(await detectLists(detect({ candidates: [candidate], page: { status: 404, title: "Not found" } }), { url: "https://a.test/x" })).toMatchObject({ reason: "not_found", next: "the URL does not exist (HTTP 404): check it" });
    expect(await detectLists(detect({ candidates: [], page: { status: 200, title: "", contentType: "application/json" } }), { url: "https://a.test/x.json" })).toMatchObject({ reason: "unsupported_format" });
    const blank = await detectLists(detect([]), { url: "https://a.test/blank" });
    expect(blank).toMatchObject({ candidates: [], reason: "empty", next: "the page loaded without a list: capture_api shows the data it loads as JSON; scrape mode text reads it as text" });
    expect(blank.next).not.toContain("detect_lists"); // never back to itself
    // a captcha the extension's policy left on the page, a sign-in wall on a page without lists
    const captcha = await detectLists(detect({ candidates: [], page: { status: 200, title: "Shop", captcha: "recaptcha_v2" } }), { url: "https://a.test/s" });
    expect(captcha).toMatchObject({ reason: "captcha", next: expect.stringContaining("with the user's consent"), hint: expect.stringContaining("guarded by a captcha (recaptcha_v2)") });
    expect(await detectLists(detect({ candidates: [], page: { status: 200, title: "Shop", wall: true } }), { url: "https://a.test/s" })).toMatchObject({ reason: "login_required", next: expect.stringContaining("use_session: true") });
    const fine = await detectLists(detect([candidate]), { url: "https://a.test/list" });
    expect(fine.reason).toBeUndefined();
    expect(fine.next).toBeUndefined();
  });

  it("capture_api: page_blocked by what the page was, no_content_seen is empty; a verdict with content has none", async () => {
    const asked = { page_words: 0, skipped: { too_large: 0, not_json: 0 }, endpoints: [] as unknown[] };
    const capture = (got: object) => captureApi(deps([], { request: async () => ({ ...asked, ...got }) }), { url: "https://a.test/x" });
    expect(await capture({ page_status: 403, page_title: "Access Denied" })).toMatchObject({ verdict: "page_blocked", reason: "http_error", next: expect.stringContaining('browser: "chrome"') });
    expect(await capture({ page_status: 202, page_challenge: "waf_challenge" })).toMatchObject({ verdict: "page_blocked", reason: "waf_challenge" });
    expect(await capture({ page_status: 429 })).toMatchObject({ verdict: "page_blocked", reason: "rate_limited" });
    expect(await capture({ page_status: 200 })).toMatchObject({ verdict: "no_content_seen", reason: "empty", next: expect.stringContaining("capture again with actions") });
    // a captcha still guarding the page is page_blocked; a sign-in wall on a page that showed nothing is login_required
    expect(await capture({ page_status: 200, page_title: "Shop", page_captcha: "hcaptcha" })).toMatchObject({ verdict: "page_blocked", reason: "captcha", suggestion: expect.stringContaining("guarded by a captcha (hcaptcha)") });
    expect(await capture({ page_status: 200, page_captcha: "cloudflare_turnstile" })).toMatchObject({ verdict: "page_blocked", reason: "waf_challenge" });
    expect(await capture({ page_status: 200, page_wall: true })).toMatchObject({ verdict: "no_content_seen", reason: "login_required", next: expect.stringContaining("with the user's consent") });
    const dom = await capture({ page_status: 200, page_words: 400 });
    expect(dom.verdict).toBe("content_in_dom");
    expect(dom).not.toHaveProperty("reason"); // spread in only when there is one
  });
});
