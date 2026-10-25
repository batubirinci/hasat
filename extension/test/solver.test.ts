import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_UNBLOCKER } from "@hasat/shared";
import { sleep } from "../src/core/pool";
import { injectToken, okEndpoint, solveCaptcha, type SolverConfig } from "../src/sw/solver";
import { clearBlockers, passChallenge, unblockerPolicy } from "../src/sw/unblock";

// jsdom's AbortSignal lacks any() (Chrome has it since 116); injectToken below needs jsdom
AbortSignal.any ??= (signals: AbortSignal[]) => {
  const ac = new AbortController();
  for (const s of signals) s.aborted ? ac.abort(s.reason) : s.addEventListener("abort", () => ac.abort(s.reason), { once: true });
  return ac.signal;
};
const cfg: SolverConfig = { enabled: true, provider: "2captcha", key: "SECRET-KEY" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let calls: { url: string; body: Record<string, unknown>; signal?: AbortSignal | null }[] = [];
let polls = 0; // getTaskResult answers "processing" this many times first
let createAnswer: Record<string, unknown> = { errorId: 0, taskId: 42 };
let delay = 0; // ms per provider call
let onCall: (path: string) => void = () => {};
const sig = () => new AbortController().signal;

beforeEach(() => {
  calls = [];
  polls = 1;
  createAnswer = { errorId: 0, taskId: 42 };
  delay = 0;
  onCall = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ url, body, signal: init.signal });
      await sleep(delay);
      onCall(url.slice(url.lastIndexOf("/") + 1));
      if (url.endsWith("/createTask")) return json(createAnswer);
      return json(polls-- > 0 ? { errorId: 0, status: "processing" } : { errorId: 0, status: "ready", solution: { gRecaptchaResponse: "TOKEN-1" } });
    }),
  );
});

describe("solveCaptcha", () => {
  it("createTask with the provider's task type, polls getTaskResult until ready", async () => {
    expect(await solveCaptcha(cfg, { category: "recaptcha_v2", sitekey: "sk", url: "https://s.test/login" }, sig(), 1)).toBe("TOKEN-1");
    expect(calls.map((c) => c.url)).toEqual(["https://api.2captcha.com/createTask", "https://api.2captcha.com/getTaskResult", "https://api.2captcha.com/getTaskResult"]);
    expect(calls[0].body).toEqual({ clientKey: "SECRET-KEY", task: { type: "RecaptchaV2TaskProxyless", websiteURL: "https://s.test/login", websiteKey: "sk" } });
    expect(calls[1].body).toEqual({ clientKey: "SECRET-KEY", taskId: 42 });
    await solveCaptcha({ ...cfg, provider: "capsolver", endpoint: "http://127.0.0.1:9/" }, { category: "cloudflare_turnstile", sitekey: "0x4AAA", url: "https://s.test" }, sig(), 1);
    expect(calls.at(-1)?.url).toBe("http://127.0.0.1:9/getTaskResult");
    expect(calls.find((c) => c.url === "http://127.0.0.1:9/createTask")?.body.task).toMatchObject({ type: "AntiTurnstileTaskProxyLess" });
  });

  it("provider errors and timeouts are clear and never show the key", async () => {
    createAnswer = { errorId: 1, errorCode: "ERROR_KEY_DOES_NOT_EXIST", errorDescription: "The key is wrong" };
    const err = await solveCaptcha(cfg, { category: "hcaptcha", sitekey: "sk", url: "https://s.test" }, sig(), 1).catch((e: Error) => e.message);
    expect(err).toBe("captcha solver (2captcha): ERROR_KEY_DOES_NOT_EXIST — The key is wrong");
    expect(err).not.toContain("SECRET");
    createAnswer = { errorId: 0, taskId: 43 };
    polls = 1000;
    await expect(solveCaptcha(cfg, { category: "hcaptcha", sitekey: "sk", url: "https://s.test" }, sig(), 1, 20)).rejects.toThrow(/no answer within 0 s/);
  });

  it("the key goes over https only (http on this machine for a local service)", async () => {
    expect([okEndpoint("https://api.x.test"), okEndpoint("http://localhost:9"), okEndpoint("http://127.0.0.1:9/s"), okEndpoint("http://[::1]:9")]).toEqual([true, true, true, true]);
    expect([okEndpoint("http://api.x.test"), okEndpoint("http://localhost.evil.test"), okEndpoint("ftp://x"), okEndpoint("nope")]).toEqual([false, false, false, false]);
    await expect(solveCaptcha({ ...cfg, endpoint: "http://solver.test" }, { category: "hcaptcha", sitekey: "sk", url: "https://s.test" }, sig(), 1)).rejects.toThrow(/https/);
    expect(calls).toEqual([]);
  });

  it("cancel aborts the request in flight and stops polling", async () => {
    const ac = new AbortController();
    polls = 1000;
    setTimeout(() => ac.abort(), 20);
    await expect(solveCaptcha(cfg, { category: "hcaptcha", sitekey: "sk", url: "https://s.test" }, ac.signal, 1)).rejects.toThrow(/abort/i);
    expect(calls.every((c) => c.signal?.aborted)).toBe(true);
    const n = calls.length;
    await sleep(20);
    expect(calls.length).toBe(n);
  });
});

describe("injectToken", () => {
  it("fills the response field and calls data-callback", () => {
    document.body.innerHTML = `<div class="g-recaptcha" data-sitekey="k" data-callback="onOk"></div><textarea id="g-recaptcha-response"></textarea>`;
    const got: string[] = [];
    (window as unknown as Record<string, unknown>).onOk = (t: string) => got.push(t);
    expect(injectToken("recaptcha_v2", "TOK")).toBe(true);
    expect((document.getElementById("g-recaptcha-response") as HTMLTextAreaElement).value).toBe("TOK");
    expect(got).toEqual(["TOK"]);
  });

  it("finds a reCAPTCHA callback in ___grecaptcha_cfg; false when there is none", () => {
    document.body.innerHTML = `<div class="g-recaptcha"></div>`;
    const got: string[] = [];
    (window as unknown as Record<string, unknown>).___grecaptcha_cfg = { clients: { 0: { x: { y: { callback: (t: string) => got.push(t) } } } } };
    expect(injectToken("recaptcha_v2", "T2")).toBe(true);
    expect(got).toEqual(["T2"]);
    document.body.innerHTML = `<div class="h-captcha"></div><textarea name="h-captcha-response"></textarea>`;
    expect(injectToken("hcaptcha", "T3")).toBe(false);
    expect((document.querySelector('[name="h-captcha-response"]') as HTMLTextAreaElement).value).toBe("T3");
  });
});

describe("clearBlockers", () => {
  let answers: unknown[] = [];
  let storage: Record<string, unknown> = {};
  let tabUrl = "";
  let failReinject = 0;
  const injected: unknown[] = [];
  const msgs: { cmd: string; policy?: { maxBlockersToProcess: number } }[] = []; // what the content script was asked
  let reinjects = 0;
  let hang = false; // the page never answers a look
  let tabStatus = "complete"; // "loading": a page that never finishes loading
  let gone = false; // the tab was closed
  vi.stubGlobal("chrome", {
    tabs: {
      sendMessage: async (_t: number, m: (typeof msgs)[number]) => {
        msgs.push(m);
        if (gone) throw new Error("No tab with id: 1.");
        if (hang) return new Promise(() => {});
        const a = answers.shift() ?? {};
        if (a instanceof Error) throw a; // a reloading page drops the reply
        return a;
      },
      get: async () => {
        if (gone) throw new Error("No tab with id: 1.");
        return { status: tabStatus, url: tabUrl };
      },
    },
    scripting: {
      executeScript: async (o: { world?: string; args?: unknown[] }) => {
        if (o.world === "MAIN") return void injected.push(o.args);
        reinjects++;
        if (failReinject-- > 0) throw new Error("Frame with ID 0 is showing error page");
      },
    },
    storage: { local: { get: async (k: string) => ({ [k]: storage[k] }) } },
  });
  beforeEach(() => {
    storage = {};
    tabUrl = "https://s.test/page";
    failReinject = 0;
    injected.length = 0;
    msgs.length = 0;
    reinjects = 0;
    hang = false;
    tabStatus = "complete";
    gone = false;
  });
  const fast = { turnstileMs: 5000, pollMs: 1, stepMs: 1 };
  const solverOn = () => (storage = { solver: { ...cfg, endpoint: "https://solver.test" } });
  const captcha = (category: string, sitekey?: string) => ({ captcha: { category, ...(sitekey ? { sitekey } : {}) } });

  it("policy: settings over the defaults, the job's own over both", async () => {
    storage = { unblocker: { newsletter_popup: "error" } };
    expect(await unblockerPolicy({ consent_banner: "warn" })).toMatchObject({ ...DEFAULT_UNBLOCKER, newsletter_popup: "error", consent_banner: "warn" });
  });

  it("blocked:<category> without the solver; warn goes on; an overlay on error blocks", async () => {
    answers = [captcha("recaptcha_v2", "k")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER, sig(), fast)).rejects.toThrow(/^blocked:recaptcha_v2$/);
    answers = [captcha("recaptcha_v2", "k")];
    await clearBlockers(1, { ...DEFAULT_UNBLOCKER, recaptcha_v2: "warn" }, sig(), fast);
    answers = [{ blocked: "age_verification" }];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER, sig(), fast)).rejects.toThrow("blocked:age_verification");
    answers = [captcha("datadome")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER, sig(), fast)).rejects.toThrow("blocked:datadome");
  });

  it("a Turnstile gets its wait, then blocks", async () => {
    answers = [captcha("cloudflare_turnstile"), captcha("cloudflare_turnstile"), {}];
    await clearBlockers(1, DEFAULT_UNBLOCKER, sig(), fast); // passed by itself on the third look
    answers = [captcha("cloudflare_turnstile"), captcha("cloudflare_turnstile")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER, sig(), { ...fast, turnstileMs: 0 })).rejects.toThrow("blocked:cloudflare_turnstile");
  });

  it("an AWS WAF challenge gets the same wait — it reloads into the page —, then blocks saying how long it waited and what to try", async () => {
    answers = [captcha("waf_challenge"), captcha("waf_challenge"), new Error("reloading"), {}];
    await clearBlockers(1, DEFAULT_UNBLOCKER, sig(), fast); // passed by itself after its reload
    answers = [captcha("waf_challenge")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER, sig(), { ...fast, turnstileMs: 0 })).rejects.toThrow(
      `blocked:waf_challenge — the site's bot check (AWS WAF) did not let the browser through in 0 s; try browser: "chrome"`,
    );
    answers = Array.from({ length: 5000 }, () => captcha("waf_challenge"));
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER, sig(), { ...fast, turnstileMs: 1600 })).rejects.toThrow("did not let the browser through in 2 s;"); // the time it really waited
    answers = [captcha("waf_challenge")];
    await expect(clearBlockers(1, { ...DEFAULT_UNBLOCKER, waf_challenge: "error" }, sig(), fast)).rejects.toThrow(/^blocked:waf_challenge$/); // error: at once, like any category
    answers = [captcha("waf_challenge")];
    await clearBlockers(1, { ...DEFAULT_UNBLOCKER, waf_challenge: "warn" }, sig(), fast); // warn: goes on
  });

  it("AWS WAF's CAPTCHA needs a person: blocked at once, saying so", async () => {
    answers = [{ captcha: { category: "custom_captcha", vendor: "aws_waf" } }];
    const t = Date.now();
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER, sig(), { ...fast, stepMs: 1000 })).rejects.toThrow(
      `blocked:custom_captcha — the site's bot check (an AWS WAF CAPTCHA) needs a person — browser: "chrome" lets the user solve it`,
    );
    expect(Date.now() - t).toBeLessThan(500);
    expect(reinjects).toBe(0);
  });

  it("passChallenge: waits while the page is a challenge that passes by itself, through its reload, and only looks (no overlay is touched)", async () => {
    answers = [captcha("waf_challenge"), captcha("waf_challenge"), new Error("reloading"), {}];
    const r = await passChallenge(1, 5000, DEFAULT_UNBLOCKER, sig(), 1);
    expect(r.left).toBeNull();
    expect(r.waitedMs).toBeGreaterThan(0); // it waited: a capture drops what the challenge fetched
    expect(reinjects).toBe(3); // after each look that was not the page yet
    expect(msgs.every((m) => m.cmd === "unblock" && m.policy?.maxBlockersToProcess === 0)).toBe(true);
    answers = [captcha("cloudflare_turnstile"), {}]; // Cloudflare's "Just a moment" passes by itself too
    expect((await passChallenge(1, 5000, DEFAULT_UNBLOCKER, sig(), 1)).left).toBeNull();
    answers = [{}];
    expect(await passChallenge(1, 5000, DEFAULT_UNBLOCKER, sig(), 1)).toEqual({ left: null, waitedMs: 0 }); // no challenge: no wait
  });

  it("passChallenge follows the run's policy: handle waits, error answers the challenge at once, warn goes on; a captcha that needs a person is answered at once", async () => {
    reinjects = 0;
    answers = [captcha("waf_challenge")];
    expect(await passChallenge(1, 5000, { ...DEFAULT_UNBLOCKER, waf_challenge: "error" }, sig(), 1)).toEqual({ left: { category: "waf_challenge" }, waitedMs: 0 });
    answers = [captcha("waf_challenge")];
    expect(await passChallenge(1, 5000, { ...DEFAULT_UNBLOCKER, waf_challenge: "warn" }, sig(), 1)).toEqual({ left: null, waitedMs: 0 });
    answers = [captcha("recaptcha_v2", "k")];
    expect(await passChallenge(1, 5000, DEFAULT_UNBLOCKER, sig(), 1)).toEqual({ left: { category: "recaptcha_v2", sitekey: "k" }, waitedMs: 0 });
    expect(reinjects).toBe(0);
  });

  it("passChallenge: gives up at its deadline — a page that does not answer or never finishes loading does not stretch it —, answering what is still there and how long it waited", async () => {
    answers = Array.from({ length: 5000 }, () => captcha("waf_challenge"));
    let t = Date.now();
    const r = await passChallenge(1, 300, DEFAULT_UNBLOCKER, sig(), 5);
    expect(r.left).toEqual({ category: "waf_challenge" });
    expect(r.waitedMs).toBeGreaterThanOrEqual(300);
    expect(Date.now() - t).toBeLessThan(1000);
    answers = [captcha("waf_challenge")];
    hang = true; // after the first look the page hangs: each look is cut at the deadline
    tabStatus = "loading";
    t = Date.now();
    await passChallenge(1, 300, DEFAULT_UNBLOCKER, sig(), 5);
    expect(Date.now() - t).toBeLessThan(1500);
  });

  it("passChallenge: a stopped run stops it, also mid-wait; a tab closed during the wait fails at once, saying so", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(passChallenge(1, 5000, DEFAULT_UNBLOCKER, ac.signal, 1)).rejects.toThrow(/abort/i);
    answers = Array.from({ length: 5000 }, () => captcha("waf_challenge"));
    const mid = new AbortController();
    setTimeout(() => mid.abort(), 100);
    let t = Date.now();
    await expect(passChallenge(1, 5000, DEFAULT_UNBLOCKER, mid.signal, 1000)).rejects.toThrow(/abort/i);
    expect(Date.now() - t).toBeLessThan(1000);
    answers = [captcha("waf_challenge")];
    setTimeout(() => (gone = true), 50);
    t = Date.now();
    await expect(passChallenge(1, 5000, DEFAULT_UNBLOCKER, sig(), 200)).rejects.toThrow("the tab was closed while its bot check was waited for");
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it("with the solver on: solves once, injects the token in the page, re-checks", async () => {
    solverOn();
    polls = 0;
    tabUrl = "https://s.test/page?session=abc#top";
    answers = [captcha("recaptcha_v2", "k"), {}];
    await clearBlockers(1, DEFAULT_UNBLOCKER, sig(), fast);
    expect(injected).toEqual([["recaptcha_v2", "TOKEN-1"]]);
    expect(calls[0].body.task).toMatchObject({ websiteURL: "https://s.test/page" }); // no query or hash to the provider
    answers = [captcha("hcaptcha", "k"), captcha("hcaptcha", "k")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER, sig(), fast)).rejects.toThrow("blocked:hcaptcha"); // still there after one solve
    storage = { solver: { ...cfg, enabled: false } };
    answers = [captcha("recaptcha_v2", "k")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER, sig(), fast)).rejects.toThrow("blocked:recaptcha_v2");
  });

  it("a solve slower than the wait: the page still gets time to settle, a failed re-inject is retried", async () => {
    solverOn();
    polls = 0;
    delay = 30; // the solve takes longer than turnstileMs
    failReinject = 1;
    answers = [captcha("recaptcha_v2", "k"), new Error("reloading"), {}];
    await clearBlockers(1, DEFAULT_UNBLOCKER, sig(), { ...fast, turnstileMs: 20 });
    expect(injected).toEqual([["recaptcha_v2", "TOKEN-1"]]);
  });

  it("cancel: stops the solve, never injects", async () => {
    solverOn();
    polls = 0;
    const ac = new AbortController();
    onCall = (path) => path === "getTaskResult" && ac.abort(); // stopped while the answer comes back
    answers = [captcha("recaptcha_v2", "k"), {}];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER, ac.signal, fast)).rejects.toThrow(/abort/i);
    expect(injected).toEqual([]);
  });

  it("the tab navigated during the solve: the token is not injected", async () => {
    solverOn();
    polls = 0;
    onCall = (path) => path === "createTask" && (tabUrl = "https://other.test/");
    answers = [captcha("recaptcha_v2", "k"), {}];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER, sig(), fast)).rejects.toThrow(/navigated/);
    expect(injected).toEqual([]);
  });

  it("at most 10 solves per run, then blocked", async () => {
    solverOn();
    polls = 0;
    const run = sig();
    for (let i = 0; i < 10; i++) {
      answers = [captcha("recaptcha_v2", "k"), {}];
      await clearBlockers(1, DEFAULT_UNBLOCKER, run, fast);
    }
    answers = [captcha("recaptcha_v2", "k"), {}];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER, run, fast)).rejects.toThrow("blocked:recaptcha_v2");
    expect(injected).toHaveLength(10);
    answers = [captcha("recaptcha_v2", "k"), {}];
    await clearBlockers(1, DEFAULT_UNBLOCKER, sig(), fast); // another run
    expect(injected).toHaveLength(11);
  });
});
