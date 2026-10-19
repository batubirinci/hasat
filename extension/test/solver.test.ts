import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_UNBLOCKER } from "@scraper61/shared";
import { injectToken, solveCaptcha, type SolverConfig } from "../src/sw/solver";
import { clearBlockers, unblockerPolicy } from "../src/sw/unblock";

const cfg: SolverConfig = { enabled: true, provider: "2captcha", key: "SECRET-KEY" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let calls: { url: string; body: Record<string, unknown> }[] = [];
let polls = 0; // getTaskResult answers "processing" this many times first
let createAnswer: Record<string, unknown> = { errorId: 0, taskId: 42 };

beforeEach(() => {
  calls = [];
  polls = 1;
  createAnswer = { errorId: 0, taskId: 42 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ url, body });
      if (url.endsWith("/createTask")) return json(createAnswer);
      return json(polls-- > 0 ? { errorId: 0, status: "processing" } : { errorId: 0, status: "ready", solution: { gRecaptchaResponse: "TOKEN-1" } });
    }),
  );
});

describe("solveCaptcha", () => {
  it("createTask with the provider's task type, polls getTaskResult until ready", async () => {
    expect(await solveCaptcha(cfg, { category: "recaptcha_v2", sitekey: "sk", invisible: true, url: "https://s.test/login" }, 1)).toBe("TOKEN-1");
    expect(calls.map((c) => c.url)).toEqual(["https://api.2captcha.com/createTask", "https://api.2captcha.com/getTaskResult", "https://api.2captcha.com/getTaskResult"]);
    expect(calls[0].body).toEqual({ clientKey: "SECRET-KEY", task: { type: "RecaptchaV2TaskProxyless", websiteURL: "https://s.test/login", websiteKey: "sk", isInvisible: true } });
    expect(calls[1].body).toEqual({ clientKey: "SECRET-KEY", taskId: 42 });
    await solveCaptcha({ ...cfg, provider: "capsolver", endpoint: "http://127.0.0.1:9/" }, { category: "cloudflare_turnstile", sitekey: "0x4AAA", url: "https://s.test" }, 1);
    expect(calls.at(-1)?.url).toBe("http://127.0.0.1:9/getTaskResult");
    expect(calls.find((c) => c.url === "http://127.0.0.1:9/createTask")?.body.task).toMatchObject({ type: "AntiTurnstileTaskProxyLess" });
  });

  it("provider errors and timeouts are clear and never show the key", async () => {
    createAnswer = { errorId: 1, errorCode: "ERROR_KEY_DOES_NOT_EXIST", errorDescription: "The key is wrong" };
    const err = await solveCaptcha(cfg, { category: "hcaptcha", sitekey: "sk", url: "https://s.test" }, 1).catch((e: Error) => e.message);
    expect(err).toBe("captcha solver (2captcha): ERROR_KEY_DOES_NOT_EXIST — The key is wrong");
    expect(err).not.toContain("SECRET");
    createAnswer = { errorId: 0, taskId: 43 };
    polls = 1000;
    await expect(solveCaptcha(cfg, { category: "hcaptcha", sitekey: "sk", url: "https://s.test" }, 1, 20)).rejects.toThrow(/no answer within 0 s/);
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
  const injected: unknown[] = [];
  vi.stubGlobal("chrome", {
    tabs: { sendMessage: async () => answers.shift() ?? {}, get: async () => ({ status: "complete", url: "https://s.test/page" }) },
    scripting: { executeScript: async (o: { world?: string; args?: unknown[] }) => void (o.world === "MAIN" && injected.push(o.args)) },
    storage: { local: { get: async (k: string) => ({ [k]: storage[k] }) } },
  });
  beforeEach(() => {
    storage = {};
    injected.length = 0;
  });
  const captcha = (category: string, sitekey?: string) => ({ captcha: { category, ...(sitekey ? { sitekey } : {}) } });

  it("policy: settings over the defaults, the job's own over both", async () => {
    storage = { unblocker: { newsletter_popup: "error" } };
    expect(await unblockerPolicy({ consent_banner: "warn" })).toMatchObject({ ...DEFAULT_UNBLOCKER, newsletter_popup: "error", consent_banner: "warn" });
  });

  it("blocked:<category> without the solver; warn goes on; an overlay on error blocks", async () => {
    answers = [captcha("recaptcha_v2", "k")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER)).rejects.toThrow(/^blocked:recaptcha_v2$/);
    answers = [captcha("recaptcha_v2", "k")];
    await clearBlockers(1, { ...DEFAULT_UNBLOCKER, recaptcha_v2: "warn" });
    answers = [{ blocked: "age_verification" }];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER)).rejects.toThrow("blocked:age_verification");
    answers = [captcha("datadome")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER)).rejects.toThrow("blocked:datadome");
  });

  it("a Turnstile gets its wait, then blocks", async () => {
    answers = [captcha("cloudflare_turnstile"), captcha("cloudflare_turnstile"), {}];
    await clearBlockers(1, DEFAULT_UNBLOCKER, 5000); // passed by itself on the third look
    answers = [captcha("cloudflare_turnstile"), captcha("cloudflare_turnstile")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER, 0)).rejects.toThrow("blocked:cloudflare_turnstile");
  });

  it("with the solver on: solves once, injects the token in the page, re-checks", { timeout: 30_000 }, async () => {
    storage = { solver: { ...cfg, endpoint: "https://solver.test" } };
    polls = 0;
    answers = [captcha("recaptcha_v2", "k"), {}];
    await clearBlockers(1, DEFAULT_UNBLOCKER);
    expect(injected).toEqual([["recaptcha_v2", "TOKEN-1"]]);
    answers = [captcha("hcaptcha", "k"), captcha("hcaptcha", "k")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER)).rejects.toThrow("blocked:hcaptcha"); // still there after one solve
    storage = { solver: { ...cfg, enabled: false } };
    answers = [captcha("recaptcha_v2", "k")];
    await expect(clearBlockers(1, DEFAULT_UNBLOCKER)).rejects.toThrow("blocked:recaptcha_v2");
  });
});
