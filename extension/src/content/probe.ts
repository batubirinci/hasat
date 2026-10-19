import { detectLists, findNextButton } from "../core/autodetect";
import { resolve } from "../core/selectors";
import type { PageFacts } from "../messages";

/** Above this many elements the probe skips the list and text checks (it runs on every tab switch and navigation). */
export const MAX_PROBE_NODES = 15000;

/** Read-only word estimate: the visible text of the first article / main / [role=main], else the body. */
export function wordEstimate(doc: Document): number {
  const el = (doc.querySelector("article, main, [role=main]") ?? doc.body) as HTMLElement | null;
  return (el?.innerText ?? el?.textContent ?? "").split(/\s+/).filter(Boolean).length; // jsdom has no innerText
}

/** The "Bu sayfada" facts of the page as it is now: no waiting, no DOM changes. */
export function probePage(doc: Document): PageFacts {
  // ponytail: theme-asset markers only; a headless (Hydrogen) store without them is not suggested — the Shopify tool still works
  const shopify = !!doc.querySelector('link[href*="cdn.shopify.com"],script[src*="cdn.shopify.com"],meta[name="shopify-digital-wallet"],meta[name="shopify-checkout-api-token"]');
  if (doc.getElementsByTagName("*").length > MAX_PROBE_NODES) return { shopify, list: null, words: 0 };
  const [best] = detectLists(doc, 1);
  const container = best ? resolve(doc, best.list.container) : null;
  return { shopify, list: best ? { count: best.count, next: !!findNextButton(doc, container) } : null, words: wordEstimate(doc) };
}
