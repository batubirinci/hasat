// @vitest-environment node
// node, not jsdom: runJson needs AbortSignal.any, which jsdom lacks (Chrome has it since 116)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type RemoteJob, type Row } from "@hasat/shared";
import { retryAfterMs, runJson } from "../src/sw/json";

vi.mock("../src/sw/robots", () => ({ robotsCheck: async () => ({ allowed: true }), respectsRobots: async () => true, politeOptions: async (o: unknown) => o }));

type Job = Extract<RemoteJob, { mode: "json" }>;
const NOW = Date.parse("2026-10-26T12:00:00Z");
const job = (urls: string[], retries = 2, concurrency = 4): Job => ({ mode: "json", requests: urls.map((url) => ({ url })), json: { retries }, options: { ...DEFAULT_OPTIONS, delayMs: 0, concurrency } });
const ok = () => new Response(JSON.stringify({ data: [{ ok: true }] }), { headers: { "content-type": "application/json" } });
const limited = (headers: Record<string, string> = {}, status = 429) => new Response("error code: 1015", { status, headers: { server: "cloudflare", ...headers } });

/** Runs the job on a fake clock; answer(url, n) gives the nth response (0-based) of a URL. Returns the rows and every fetch as {url, at ms, status}. */
async function timed(j: Job, answer: (url: string, n: number) => Response, signal = new AbortController().signal) {
  const calls: { url: string; at: number; status: number }[] = [];
  const t0 = Date.now();
  vi.stubGlobal("fetch", async (url: string) => {
    const r = answer(url, calls.filter((c) => c.url === url).length);
    calls.push({ url, at: Date.now() - t0, status: r.status });
    return r;
  });
  const rows: Row[] = [];
  const done = runJson(j, { rows: async (r, start) => void rows.splice(start, r.length, ...r), progress: () => {} }, signal).catch((e: unknown) => {
    if (!signal.aborted) throw e; // a stopped run ends with the abort, as when fetch throws it
  });
  await vi.runAllTimersAsync();
  await done;
  return { rows, calls, at: (url: string) => calls.filter((c) => c.url === url).map((c) => c.at) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(NOW);
  vi.spyOn(Math, "random").mockReturnValue(0.5); // jitter ±0
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("retryAfterMs", () => {
  it("seconds or an HTTP date (from now); anything else is no Retry-After", () => {
    expect(retryAfterMs("3", NOW)).toBe(3000);
    expect(retryAfterMs(" 0 ", NOW)).toBe(0);
    expect(retryAfterMs(new Date(NOW + 5000).toUTCString(), NOW)).toBe(5000);
    expect(retryAfterMs(new Date(NOW - 5000).toUTCString(), NOW)).toBe(0); // already past
    for (const v of [null, "", "soon", "-1", "1.5"]) expect(retryAfterMs(v, NOW), String(v)).toBeUndefined();
  });
});

describe("json mode backs off like a rate limit asks", () => {
  it("no Retry-After: 2 s, then 4 s (±20%)", async () => {
    const r = await timed(job(["https://a.test/x"]), (_u, n) => (n < 2 ? limited() : ok()));
    expect(r.at("https://a.test/x")).toEqual([0, 2000, 6000]);
    expect(r.rows).toEqual([{ _source_url: "https://a.test/x", ok: true }]);
    vi.mocked(Math.random).mockReturnValue(0);
    expect((await timed(job(["https://a.test/y"]), (_u, n) => (n < 2 ? limited() : ok()))).at("https://a.test/y")).toEqual([0, 1600, 4800]);
  });

  it("Retry-After as an HTTP date is waited for (it was 0 ms); seconds are honoured up to 60 s", async () => {
    const date = await timed(job(["https://a.test/d"]), (_u, n) => (n ? ok() : limited({ "retry-after": new Date(Date.now() + 5000).toUTCString() })));
    expect(date.at("https://a.test/d")).toEqual([0, 5000]);
    const secs = await timed(job(["https://a.test/s"]), (_u, n) => (n ? ok() : limited({ "retry-after": "3" })));
    expect(secs.at("https://a.test/s")).toEqual([0, 3000]);
    const cap = await timed(job(["https://a.test/c"]), (_u, n) => (n ? ok() : limited({ "retry-after": "60" })));
    expect(cap.at("https://a.test/c")).toEqual([0, 60_000]);
  });

  it("a Retry-After over 60 s is not waited for: that URL and the host's others fail at once, other hosts go on", async () => {
    const urls = ["https://a.test/1", "https://a.test/2", "https://b.test/1", "https://a.test/3"];
    const r = await timed(job(urls, 2, 1), (u) => (u.startsWith("https://a.test/") ? limited({ "retry-after": "120" }) : ok()));
    expect(r.calls.map((c) => c.url)).toEqual(["https://a.test/1", "https://b.test/1"]);
    expect(r.rows.map((x) => x._error ?? x.ok)).toEqual([
      "HTTP 429: a.test asks to wait 120 s (Retry-After) — try again later",
      "a.test asks to wait 120 s (Retry-After) — try again later",
      true,
      "a.test asks to wait 120 s (Retry-After) — try again later",
    ]);
  });

  it("the probe: 20 URLs, 4 lanes, every answer 503 with Retry-After 3600 — fails in seconds, not 1140 s", async () => {
    const urls = Array.from({ length: 20 }, (_, i) => `https://a.test/${i}`);
    const r = await timed(job(urls, 2, 4), () => limited({ "retry-after": "3600" }, 503));
    expect(Date.now() - NOW).toBeLessThan(5000);
    expect(r.calls.length).toBeLessThanOrEqual(4);
    expect(r.rows).toHaveLength(20);
    expect(r.rows.every((x) => /a\.test asks to wait 3600 s \(Retry-After\) — try again later$/.test(String(x._error)))).toBe(true);
  });

  it("a breaker: after 3 URLs in a row still rate limited after their retries, the host's other URLs are not sent", async () => {
    const urls = Array.from({ length: 8 }, (_, i) => `https://a.test/${i}`);
    const r = await timed(job(urls, 1, 1), () => limited());
    expect(r.calls).toHaveLength(6); // 3 URLs × 2 tries
    expect(r.rows.slice(0, 3).map((x) => x._error)).toEqual(Array(3).fill("HTTP 429 after 2 tries, 2.0 s waited: error code: 1015"));
    expect(r.rows.slice(3).every((x) => String(x._error).startsWith("stopped: a.test kept answering 429 — 3 URLs in a row were still rate limited after their retries"))).toBe(true);
    // a success in between resets the count
    const mixed = await timed(job(urls, 0, 1), (u) => (/[25]$/.test(u) ? ok() : limited()));
    expect(mixed.calls).toHaveLength(8);
  });

  it("retries 0 fails fast as before: a 429 makes no other request wait", async () => {
    const r = await timed(job(["https://a.test/1", "https://a.test/2"], 0, 1), (u) => (u.endsWith("1") ? limited() : ok()));
    expect(r.at("https://a.test/2")).toEqual([0]);
    expect(r.rows[0]).toMatchObject({ _status: "http_error", _error: "HTTP 429: error code: 1015" });
  });

  it("a 429 (or 503) pauses every request to that host until its cooldown ends; other hosts go on", async () => {
    const urls = ["https://a.test/1", "https://a.test/2", "https://b.test/1", "https://a.test/3"];
    const r = await timed(job(urls, 2, 3), (u, n) => (u === urls[0] && !n ? limited({ "retry-after": "5" }) : ok()));
    const first429 = r.calls.findIndex((c) => c.status === 429);
    const later = r.calls.slice(first429 + 1);
    expect(later.filter((c) => c.url.startsWith("https://a.test/")).every((c) => c.at >= 5000)).toBe(true);
    expect(r.at("https://b.test/1")).toEqual([0]);
    // when the cooldown ends the lanes go one after another (250 ms apart), not all at once
    expect([r.at("https://a.test/1")[1], r.at("https://a.test/2")[0], r.at("https://a.test/3")[0]]).toEqual([5000, 5250, 5500]);
    expect(r.rows.every((x) => x.ok === true)).toBe(true);
    const s = await timed(job(["https://c.test/1", "https://c.test/2"], 1, 1), (u, n) => (u.endsWith("1") && !n ? limited({}, 503) : ok()));
    expect(s.at("https://c.test/2")[0]).toBeGreaterThanOrEqual(2000); // after the 503's cooldown
  });

  it("the failed row says the status, the tries and the total wait", async () => {
    const r = await timed(job(["https://a.test/always"]), () => limited());
    expect(r.calls).toHaveLength(3);
    expect(r.rows).toEqual([{ _source_url: "https://a.test/always", _status: "http_error", _error: "HTTP 429 after 3 tries, 6.0 s waited: error code: 1015", _http_status: 429 }]);
    const once = await timed(job(["https://a.test/bad"]), () => new Response("nope", { status: 400 }));
    expect(once.rows[0]._error).toBe("HTTP 400: nope"); // one try: as before
  });

  it("a cancelled run does not sit out a cooldown", async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 1000);
    const r = await timed(job(["https://a.test/1", "https://a.test/2"], 2, 1), () => limited({ "retry-after": "60" }), ac.signal);
    expect(Date.now() - NOW).toBeLessThan(2000);
    expect(r.calls).toHaveLength(1);
  });
});
