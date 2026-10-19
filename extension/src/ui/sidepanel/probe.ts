import { isMapsUrl } from "../../core/maps";
import type { ShopInfo } from "../../core/shopify";
import type { PageFacts } from "../../messages";

export type Suggestion =
  | { kind: "unsupported" }
  | { kind: "none" }
  | { kind: "maps" }
  | { kind: "shopify"; name: string }
  | { kind: "list"; count: number; next: boolean }
  | { kind: "text"; words: number };

/** The two probes that need the page or the network; stubbed in tests. */
export type Probes = { shopify: (origin: string, signal: AbortSignal) => Promise<ShopInfo | null>; page: () => Promise<PageFacts> };

export const TEXT_WORDS = 300;

/**
 * What the "Bu sayfada" card suggests for a tab, best first: a Google Maps search, a Shopify store, a repeating list, an
 * article (main text ≥ 300 words). Never navigates or opens tabs. The store's /meta.json is asked only when the page carries
 * Shopify markers (no 404s on every other site). Both probes share one budget; a probe that fails or is late counts as
 * "nothing found". Non-http(s) pages are "unsupported".
 */
export async function suggest(url: string | undefined, probes: Probes, budgetMs = 3000): Promise<Suggestion> {
  if (!url || !/^https?:\/\//.test(url)) return { kind: "unsupported" };
  if (isMapsUrl(url)) return { kind: "maps" };
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      ac.abort();
      resolve(null);
    }, budgetMs);
  });
  const within = <T>(p: Promise<T>) => Promise.race([p.catch(() => null), deadline]);
  try {
    const page = await within(probes.page());
    const shop = page?.shopify ? await within(probes.shopify(new URL(url).origin, ac.signal)) : null;
    if (shop) return { kind: "shopify", name: shop.name };
    if (page?.list) return { kind: "list", ...page.list };
    if (page && page.words >= TEXT_WORDS) return { kind: "text", words: page.words };
    return { kind: "none" };
  } finally {
    clearTimeout(timer);
  }
}
