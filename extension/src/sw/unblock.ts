import { DEFAULT_UNBLOCKER, type UnblockerPolicy } from "@scraper61/shared";
import { sleep } from "../core/pool";
import type { Captcha } from "../core/unblock";
import { injectToken, SOLVABLE, solveCaptcha, solverConfig, type Solvable } from "./solver";
import { send, waitLoaded } from "./tabs";

/** A run's policy: the defaults (spec §3.2.2), then Settings in the side panel, then the job's own (scrape / recipe unblocker). */
export async function unblockerPolicy(job?: Partial<UnblockerPolicy>): Promise<UnblockerPolicy> {
  const { unblocker } = await chrome.storage.local.get("unblocker");
  return { ...DEFAULT_UNBLOCKER, ...(unblocker as Partial<UnblockerPolicy> | undefined), ...job };
}

const reinject = async (tabId: number) => {
  await waitLoaded(tabId, 15_000);
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
};

/**
 * Before extraction on an injected tab (spec §3.2.2). The content script dismisses overlays per policy; a captcha that
 * guards the page is decided here: "warn" goes on; a Turnstile on "handle" gets turnstileMs to pass by itself (the
 * challenge page reloads); then reCAPTCHA v2, hCaptcha and Turnstile go to the opt-in solver (Settings) once; anything
 * left throws "blocked:<category>", which becomes the page's _error.
 */
export async function clearBlockers(tabId: number, policy: UnblockerPolicy, turnstileMs = 15_000): Promise<void> {
  const end = Date.now() + turnstileMs;
  let solved = false;
  for (;;) {
    const r = await send<{ blocked?: string; captcha?: Captcha }>(tabId, { cmd: "unblock", policy }).catch(() => null); // a reloading page drops the reply
    if (!r) {
      if (Date.now() >= end) throw new Error("the page did not settle");
      await sleep(1000);
      await reinject(tabId);
      continue;
    }
    if (r.blocked) throw new Error(`blocked:${r.blocked}`);
    const c = r.captcha;
    if (!c || policy[c.category] === "warn") return;
    if (c.category === "cloudflare_turnstile" && policy[c.category] === "handle" && Date.now() < end) {
      await sleep(1000);
      await reinject(tabId);
      continue;
    }
    const solver = !solved && c.sitekey && SOLVABLE.has(c.category) ? await solverConfig() : null;
    if (!solver) throw new Error(`blocked:${c.category}`);
    const url = (await chrome.tabs.get(tabId)).url ?? "";
    const token = await solveCaptcha(solver, { category: c.category as Solvable, sitekey: c.sitekey!, invisible: c.invisible, url });
    await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: injectToken, args: [c.category, token] });
    solved = true;
    await sleep(2000); // the callback may submit and navigate
    await reinject(tabId);
  }
}
