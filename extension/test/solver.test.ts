import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_UNBLOCKER } from "@scraper61/shared";
import { sleep } from "../src/core/pool";
import { injectToken, okEndpoint, solveCaptcha, type SolverConfig } from "../src/sw/solver";
import { clearBlockers, unblockerPolicy } from "../src/sw/unblock";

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
  vi.stubGlobal("chrome", {
    tabs: {
      sendMessage: async () => {
        const a = answers.shift() ?? {};
        if (a instanceof Error) throw a; // a reloading page drops the reply
        return a;
      },
      get: async () => ({ status: "complete", url: tabUrl }),
    },
    scripting: {
      executeScript: async (o: { world?: string; args?: unknown[] }) => {
        if (o.world === "MAIN") return void injected.push(o.args);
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
