import { DEFAULT_UNBLOCKER, WAF_CAPTCHA, wafBlocked, type UnblockerPolicy } from "@hasat/shared";
import { sleep } from "../core/pool";
import type { Captcha } from "../core/unblock";
import { injectToken, MAX_SOLVES, SOLVABLE, solveCaptcha, solverConfig, type Solvable } from "./solver";
import { send, waitLoaded } from "./tabs";

/** A run's policy: the defaults (spec §3.2.2), then Settings in the side panel, then the job's own (scrape / recipe unblocker). */
export async function unblockerPolicy(job?: Partial<UnblockerPolicy>): Promise<UnblockerPolicy> {
  const { unblocker } = await chrome.storage.local.get("unblocker");
  return { ...DEFAULT_UNBLOCKER, ...(unblocker as Partial<UnblockerPolicy> | undefined), ...job };
}

// a page still reloading (error page, closed tab) is retried by the caller's loop until its deadline
const reinject = (tabId: number, ms = 15_000) =>
  waitLoaded(tabId, ms)
    .then(() => chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] }))
    .catch(() => {});
/** The page's address without query and hash: what the provider gets, and what must not change during a solve. */
const pageOf = (url = "") => {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return "";
  }
};
const solves = new WeakMap<AbortSignal, number>(); // per run: the run's signal

/** How long a bot check that passes by itself gets to do so. */
export const CHALLENGE_MS = 15_000;
// AWS WAF's challenge and Cloudflare's "Just a moment" get a token and reload into the page by themselves
const SELF_PASSING = new Set<string>(["cloudflare_turnstile", "waf_challenge"]);
const LOOK: UnblockerPolicy = { ...DEFAULT_UNBLOCKER, maxBlockersToProcess: 0 }; // unblockPage then only looks for a captcha: no overlay is touched

/** The error of a page a captcha still guards; waitedMs = how long a challenge that passes by itself was waited for. */
export const blockedError = (c: Captcha, policy: UnblockerPolicy, waitedMs: number) =>
  c.vendor === "aws_waf" ? WAF_CAPTCHA : c.category === "waf_challenge" && policy.waf_challenge === "handle" ? wafBlocked(Math.round(waitedMs / 1000)) : `blocked:${c.category}`;

/**
 * The captcha that guards the page after the policy had its say: none (or one on "warn"); one that passes by itself (SELF_PASSING) on
 * "handle" is waited for up to ms — a look every stepMs, the content script injected again after each (the reload drops it), every step cut
 * at the deadline — and answered when still there; any other at once. waitedMs = how long it waited (0: no wait). Only looks: detect_lists,
 * a list's start page and capture_api run it after the load (no overlay of theirs is dismissed); clearBlockers runs it for "handle". signal
 * (the run's) stops it; a tab closed meanwhile fails it at once.
 */
export async function passChallenge(tabId: number, ms: number, policy: UnblockerPolicy, signal?: AbortSignal, stepMs = 1000): Promise<{ left: Captcha | null; waitedMs: number }> {
  const start = Date.now();
  const rest = () => Math.max(0, start + ms - Date.now());
  for (let waited = false; ; waited = true) {
    signal?.throwIfAborted();
    const r = await send<{ captcha?: Captcha }>(tabId, { cmd: "unblock", policy: LOOK }, Math.min(5000, Math.max(500, rest()))).catch(() => null); // a reloading page drops the reply
    if (!r && !(await chrome.tabs.get(tabId).catch(() => null))) throw new Error("the tab was closed while its bot check was waited for");
    const c = r?.captcha;
    const waitedMs = waited ? Math.max(1, Date.now() - start) : 0;
    if (r && (!c || policy[c.category] === "warn")) return { left: null, waitedMs };
    if (c && !(SELF_PASSING.has(c.category) && policy[c.category] === "handle")) return { left: c, waitedMs };
    if (!rest()) return { left: c ?? null, waitedMs };
    await sleep(Math.min(stepMs, rest()), signal);
    signal?.throwIfAborted();
    await reinject(tabId, Math.max(100, rest()));
  }
}

/**
 * Before extraction on an injected tab (spec §3.2.2). The content script dismisses overlays per policy; a captcha that
 * guards the page is decided here: "warn" goes on; a Turnstile or AWS WAF's challenge on "handle" gets turnstileMs to pass by itself
 * (passChallenge: the challenge page reloads); then reCAPTCHA v2, hCaptcha and Turnstile go to the opt-in solver (Settings) once, at most
 * MAX_SOLVES times per run; anything left throws "blocked:<category>" (AWS WAF's says how long it waited and what to try), which becomes
 * the page's _error. signal is the run's: Stop ends the wait and the solve, and a token is injected only into the page it was solved for.
 */
export async function clearBlockers(tabId: number, policy: UnblockerPolicy, signal: AbortSignal, t = { turnstileMs: CHALLENGE_MS, pollMs: 5000, stepMs: 1000 }): Promise<void> {
  const start = Date.now();
  let end = start + t.turnstileMs;
  let solved = false;
  for (;;) {
    signal.throwIfAborted();
    const r = await send<{ blocked?: string; captcha?: Captcha }>(tabId, { cmd: "unblock", policy }).catch(() => null); // a reloading page drops the reply
    if (!r) {
      if (Date.now() >= end) throw new Error("the page did not settle");
      await sleep(t.stepMs);
      await reinject(tabId);
      continue;
    }
    if (r.blocked) throw new Error(`blocked:${r.blocked}`);
    const c = r.captcha;
    if (!c || policy[c.category] === "warn") return;
    if (SELF_PASSING.has(c.category) && policy[c.category] === "handle" && Date.now() < end) {
      await passChallenge(tabId, end - Date.now(), policy, signal, t.stepMs);
      continue;
    }
    const n = solves.get(signal) ?? 0;
    const solver = !solved && n < MAX_SOLVES && c.sitekey && SOLVABLE.has(c.category) ? await solverConfig() : null;
    if (!solver) throw new Error(blockedError(c, policy, Date.now() - start));
    solves.set(signal, n + 1);
    const url = pageOf((await chrome.tabs.get(tabId)).url);
    const token = await solveCaptcha(solver, { category: c.category as Solvable, sitekey: c.sitekey!, url }, signal, t.pollMs);
    signal.throwIfAborted();
    if (pageOf((await chrome.tabs.get(tabId)).url) !== url) throw new Error("captcha solver: the tab navigated away during the solve");
    await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: injectToken, args: [c.category, token] });
    solved = true;
    end = Date.now() + t.turnstileMs; // the solve took its own time: the page gets the full wait to settle
    await sleep(2 * t.stepMs); // the callback may submit and navigate
    await reinject(tabId);
  }
}
