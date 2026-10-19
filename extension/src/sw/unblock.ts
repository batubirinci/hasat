import { DEFAULT_UNBLOCKER, type UnblockerPolicy } from "@scraper61/shared";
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
const reinject = (tabId: number) =>
  waitLoaded(tabId, 15_000)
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

/**
 * Before extraction on an injected tab (spec §3.2.2). The content script dismisses overlays per policy; a captcha that
 * guards the page is decided here: "warn" goes on; a Turnstile on "handle" gets turnstileMs to pass by itself (the
 * challenge page reloads); then reCAPTCHA v2, hCaptcha and Turnstile go to the opt-in solver (Settings) once, at most
 * MAX_SOLVES times per run; anything left throws "blocked:<category>", which becomes the page's _error. signal is the
 * run's: Stop ends the wait and the solve, and a token is injected only into the page it was solved for.
 */
export async function clearBlockers(tabId: number, policy: UnblockerPolicy, signal: AbortSignal, t = { turnstileMs: 15_000, pollMs: 5000, stepMs: 1000 }): Promise<void> {
  let end = Date.now() + t.turnstileMs;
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
    if (c.category === "cloudflare_turnstile" && policy[c.category] === "handle" && Date.now() < end) {
      await sleep(t.stepMs);
      await reinject(tabId);
      continue;
    }
    const n = solves.get(signal) ?? 0;
    const solver = !solved && n < MAX_SOLVES && c.sitekey && SOLVABLE.has(c.category) ? await solverConfig() : null;
    if (!solver) throw new Error(`blocked:${c.category}`);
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
