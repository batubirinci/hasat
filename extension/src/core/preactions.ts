import type { PreAction } from "@hasat/shared";
import { DESTRUCTIVE, norm } from "./dom";

export const MAX_PRE_ACTIONS = 3;

export type PreActionReport = {
  executed: number;
  skipped: { index: number; kind: PreAction["kind"]; reason: string }[];
};

const SPACED_DESTRUCTIVE = /\b(?:sign|log)\s+(?:out|off)\b/i;

export function isDestructiveLabel(text: string): boolean {
  return DESTRUCTIVE.test(text) || SPACED_DESTRUCTIVE.test(text);
}

export function isDestructiveElement(el: Element): boolean {
  const parts = [
    norm(el.textContent),
    el.getAttribute("aria-label") ?? "",
    el.getAttribute("title") ?? "",
    el.getAttribute("href") ?? "",
    el.getAttribute("name") ?? "",
  ].join(" ");
  return isDestructiveLabel(parts);
}

/**
 * Runs up to MAX_PRE_ACTIONS (3) safe pre-extraction steps (click, wait_for, scroll_to).
 * Always refuses clicking any element matching DESTRUCTIVE (logout/delete/remove/cancel/etc.).
 */
export async function runPreActions(doc: Document, actions: PreAction[]): Promise<PreActionReport> {
  const capped = actions.slice(0, MAX_PRE_ACTIONS);
  const skipped: PreActionReport["skipped"] = [];
  let executed = 0;

  for (let i = 0; i < capped.length; i++) {
    const a = capped[i];
    if (a.kind === "wait_for") {
      const timeout = Math.min(Math.max(a.timeoutMs ?? 3000, 100), 10000);
      const deadline = Date.now() + timeout;
      let found = false;
      while (Date.now() <= deadline) {
        try {
          if (doc.querySelector(a.css)) {
            found = true;
            break;
          }
        } catch {
          skipped.push({ index: i, kind: a.kind, reason: "invalid_css" });
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      if (found) executed++;
      else if (!skipped.some((s) => s.index === i)) skipped.push({ index: i, kind: a.kind, reason: "timeout" });
      continue;
    }

    let el: Element | null = null;
    try {
      el = doc.querySelector(a.css);
    } catch {
      skipped.push({ index: i, kind: a.kind, reason: "invalid_css" });
      continue;
    }
    if (!el) {
      skipped.push({ index: i, kind: a.kind, reason: "not_found" });
      continue;
    }
    if (a.kind === "scroll_to") {
      el.scrollIntoView?.({ block: "center" });
      executed++;
      continue;
    }
    if (a.kind === "click") {
      if (isDestructiveElement(el)) {
        skipped.push({ index: i, kind: a.kind, reason: "destructive_refused" });
        continue;
      }
      if (el instanceof HTMLElement) {
        el.scrollIntoView?.({ block: "center" });
        el.click();
        executed++;
      } else {
        skipped.push({ index: i, kind: a.kind, reason: "not_clickable" });
      }
    }
  }

  return { executed, skipped };
}
