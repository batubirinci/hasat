import { sleep } from "../core/pool";
import type { CaptchaCategory } from "../core/unblock";

/** Settings → captcha solver, in chrome.storage.local only ("solver"): never sent to the daemon, never in recipes or logs. */
export type SolverConfig = { enabled: boolean; provider: "2captcha" | "capsolver"; key: string; endpoint?: string };
export type Solvable = Extract<CaptchaCategory, "recaptcha_v2" | "hcaptcha" | "cloudflare_turnstile">;
export const SOLVABLE = new Set<string>(["recaptcha_v2", "hcaptcha", "cloudflare_turnstile"]);
export const MAX_SOLVES = 10; // per run; every solve is billed

const ENDPOINT = { "2captcha": "https://api.2captcha.com", capsolver: "https://api.capsolver.com" };
const TASK: Record<SolverConfig["provider"], Record<Solvable, string>> = {
  "2captcha": { recaptcha_v2: "RecaptchaV2TaskProxyless", hcaptcha: "HCaptchaTaskProxyless", cloudflare_turnstile: "TurnstileTaskProxyless" },
  capsolver: { recaptcha_v2: "ReCaptchaV2TaskProxyLess", hcaptcha: "HCaptchaTaskProxyLess", cloudflare_turnstile: "AntiTurnstileTaskProxyLess" },
};

/** The key goes over https only; http just to this machine (a local compatible service). */
export function okEndpoint(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
  } catch {
    return false;
  }
}

/** The solver settings when the solver is on and has a key, else null. */
export async function solverConfig(): Promise<SolverConfig | null> {
  const { solver } = await chrome.storage.local.get("solver");
  const s = solver as SolverConfig | undefined;
  return s?.enabled && s.key ? s : null;
}

/**
 * Solves one captcha with the user's provider (createTask, then getTaskResult every pollMs until ready, ≤ timeoutMs)
 * and returns the token. Errors name the provider's error code, never the key. signal (the run's cancel) aborts it.
 */
export async function solveCaptcha(cfg: SolverConfig, c: { category: Solvable; sitekey: string; url: string }, signal: AbortSignal, pollMs = 5000, timeoutMs = 120_000): Promise<string> {
  const base = (cfg.endpoint || ENDPOINT[cfg.provider]).replace(/\/+$/, "");
  if (!okEndpoint(base)) throw new Error("captcha solver: the API URL must be https://");
  const call = async (path: string, body: object) => {
    signal.throwIfAborted();
    const r = await fetch(`${base}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientKey: cfg.key, ...body }), signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
    const j = (await r.json().catch(() => ({}))) as { errorId?: number; errorCode?: string; errorDescription?: string; taskId?: unknown; status?: string; solution?: { gRecaptchaResponse?: string; token?: string } };
    if (!r.ok || j.errorId) throw new Error(`captcha solver (${cfg.provider}): ${j.errorCode ?? `HTTP ${r.status}`}${j.errorDescription ? ` — ${j.errorDescription}` : ""}`);
    return j;
  };
  const task = { type: TASK[cfg.provider][c.category], websiteURL: c.url, websiteKey: c.sitekey };
  const { taskId } = await call("createTask", { task });
  for (const end = Date.now() + timeoutMs; Date.now() < end; ) {
    await sleep(pollMs);
    const r = await call("getTaskResult", { taskId });
    if (r.status !== "ready") continue;
    const token = r.solution?.gRecaptchaResponse ?? r.solution?.token;
    if (!token) throw new Error(`captcha solver (${cfg.provider}): the answer has no token`);
    return token;
  }
  throw new Error(`captcha solver (${cfg.provider}): no answer within ${Math.round(timeoutMs / 1000)} s`);
}

/**
 * Runs in the page's MAIN world (executeScript func, so it must be self-contained): puts the token into the widget's
 * response fields and calls its callback — data-callback, or for reCAPTCHA the one in ___grecaptcha_cfg. True when a
 * callback was called.
 */
export function injectToken(category: string, token: string): boolean {
  const field = { recaptcha_v2: "g-recaptcha-response", hcaptcha: "h-captcha-response", cloudflare_turnstile: "cf-turnstile-response" }[category] ?? "";
  const widget = { recaptcha_v2: ".g-recaptcha", hcaptcha: ".h-captcha", cloudflare_turnstile: ".cf-turnstile" }[category] ?? "";
  for (const el of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(`[name="${field}"], #${field}, [name="g-recaptcha-response"]`)) el.value = token;
  const w = window as unknown as Record<string, unknown>;
  const name = document.querySelector(widget)?.getAttribute("data-callback") ?? "";
  let cb: unknown = name ? w[name] : undefined;
  const find = (o: unknown, depth: number): unknown => {
    if (!o || typeof o !== "object" || depth > 5) return undefined;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (k === "callback" && typeof v === "function") return v;
      const f = find(v, depth + 1);
      if (f) return f;
    }
    return undefined;
  };
  if (typeof cb !== "function" && category === "recaptcha_v2") cb = find(w.___grecaptcha_cfg, 0);
  if (typeof cb !== "function") return false;
  (cb as (t: string) => void)(token);
  return true;
}
