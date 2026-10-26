/**
 * Tracking / redirect links (JustWatch's click.justwatch.com/a?r=…, Facebook's l.php?u=…, Google's /url?q=…) read for the address they
 * lead to — from the link alone, no request is made. t.co and other short links hold no address: they stay as they are.
 */

/** Query parameters that hold the address a link redirects to; matched without case, "_" or "-" (redirectUrl = redirect_url). */
const PARAMS = new Set(["r", "u", "url", "target", "dest", "destination", "redirect", "redirecturl", "redirecturi", "to", "link", "goto", "out"]);
/** Pages where q is the address, not a search: Google's /url, YouTube's /redirect. */
const Q_PAGES = /^(?:www\.)?google\.(?:[a-z]{2,3}|com?\.[a-z]{2})\/url$|^(?:www\.|m\.)?youtube\.com\/redirect$/;

/** An absolute http(s) URL, else undefined (javascript:, data:, a relative or broken address). */
function httpUrl(s: string): URL | undefined {
  if (!/^https?:\/\//i.test(s)) return undefined;
  try {
    return new URL(s);
  } catch {
    return undefined;
  }
}

/** An address percent-encoded once more than its parameter ("https%3A%2F%2F…"), decoded up to twice. */
function decoded(s: string): string {
  for (let i = 0; i < 2 && /^https?%3A/i.test(s); i++) {
    try {
      s = decodeURIComponent(s);
    } catch {
      break;
    }
  }
  return s;
}

/** The address one wrapper leads to. */
function unwrap(url: URL): URL | undefined {
  const host = url.hostname;
  if (host === "href.li") return httpUrl(decoded(url.search.slice(1)));
  if (host === "urldefense.com") {
    const v3 = /\/v3\/__(.+?)__;/.exec(url.href)?.[1]; // ponytail: a v3 address with "*" stands for characters listed after it: left alone
    return v3 && !v3.includes("*") ? httpUrl(v3) : undefined;
  }
  if (host === "urldefense.proofpoint.com") {
    const u = url.searchParams.get("u"); // v2: "https-3A__example.com_a-5Fb" = https://example.com/a_b
    return u ? httpUrl(decoded(u.replace(/_/g, "/").replace(/-/g, "%"))) : undefined;
  }
  const q = Q_PAGES.test(host + url.pathname);
  for (const [k, v] of url.searchParams) {
    const key = k.toLowerCase().replace(/[_-]/g, "");
    const to = (PARAMS.has(key) || (q && key === "q")) && httpUrl(decoded(v.trim()));
    if (to) return to;
  }
  return undefined;
}

/** The http(s) address a tracking / redirect link leads to, nested wrappers unwrapped up to 3 times; undefined when v is no such link. */
export function linkDestination(v: string): string | undefined {
  if (!/http/i.test(v.trim().slice(7))) return undefined; // no address inside: the common plain link, without parsing it
  let url = httpUrl(v.trim());
  let to: URL | undefined;
  for (let i = 0; url && i < 3; i++) {
    const next = unwrap(url);
    if (!next) break;
    to = url = next;
  }
  return to?.href;
}

/** Well-known streaming and shopping sites, matched on host + path; the first match names it. */
const PROVIDERS: [RegExp, string][] = [
  [/(?:^|\.)amazon\.(?:[a-z]{2,3}|com?\.[a-z]{2})\/gp\/video\//, "Prime Video"],
  [/(?:^|\.)primevideo\.com\//, "Prime Video"],
  [/(?:^|\.)amazon\.(?:[a-z]{2,3}|com?\.[a-z]{2})\//, "Amazon"],
  [/(?:^|\.)netflix\.com\//, "Netflix"],
  [/^tv\.apple\.com\//, "Apple TV"], // Apple TV+ (subscription) and Apple TV (rent / buy) share the host
  [/^itunes\.apple\.com\//, "Apple (iTunes)"],
  [/(?:^|\.)disneyplus\.com\//, "Disney+"],
  [/(?:^|\.)(?:max|hbomax)\.com\//, "Max"],
  [/(?:^|\.)hulu\.com\//, "Hulu"],
  [/(?:^|\.)paramountplus\.com\//, "Paramount+"],
  [/(?:^|\.)peacocktv\.com\//, "Peacock"],
  [/(?:^|\.)(?:youtube\.com|youtu\.be)\//, "YouTube"],
  [/^play\.google\.com\//, "Google Play"],
  [/(?:^|\.)crunchyroll\.com\//, "Crunchyroll"],
  [/(?:^|\.)mubi\.com\//, "MUBI"],
  [/(?:^|\.)tubitv\.com\//, "Tubi"],
  [/(?:^|\.)pluto\.tv\//, "Pluto TV"],
  [/(?:^|\.)(?:vudu\.com|athome\.fandango\.com)\//, "Fandango at Home"],
  [/(?:^|\.)blutv\.com\//, "BluTV"],
  [/(?:^|\.)exxen\.com\//, "Exxen"],
  [/(?:^|\.)gain\.tv\//, "Gain"],
  [/(?:^|\.)tabii\.com\//, "tabii"],
  [/(?:^|\.)puhutv\.com\//, "puhutv"],
  [/(?:^|\.)ebay\.(?:[a-z]{2,3}|com?\.[a-z]{2})\//, "eBay"],
  [/(?:^|\.)walmart\.com\//, "Walmart"],
  [/(?:^|\.)etsy\.com\//, "Etsy"],
  [/(?:^|\.)aliexpress\.(?:com|us)\//, "AliExpress"],
  [/(?:^|\.)bestbuy\.com\//, "Best Buy"],
  [/(?:^|\.)target\.com\//, "Target"],
  [/(?:^|\.)trendyol\.com\//, "Trendyol"],
  [/(?:^|\.)hepsiburada\.com\//, "Hepsiburada"],
];

/** The provider a link's host is (Netflix, Prime Video, Amazon…), undefined for any other. */
export function linkProvider(v: string): string | undefined {
  const url = httpUrl(v.trim());
  return url && PROVIDERS.find(([re]) => re.test(url.hostname + url.pathname))?.[1];
}

/** A link's derived cells, keyed by the suffix of their column. */
type Link = { destination: string; destination_host: string; provider: string; country: string };

function readLink(v: string): Link {
  const url = httpUrl(v.trim());
  if (!url) return { destination: "", destination_host: "", provider: "", country: "" };
  const dest = linkDestination(url.href) ?? url.href;
  const country = url.searchParams.get("uct_country") ?? ""; // JustWatch's click links say the country of the offer
  return { destination: dest, destination_host: new URL(dest).hostname, provider: linkProvider(dest) ?? "", country: /^[a-z]{2}$/i.test(country) ? country.toUpperCase() : "" };
}

/**
 * The columns to add after a column of links when at least 20% of its filled values, or at least 3, are tracking / redirect links:
 * <column>_destination (where each link leads: the unwrapped address, a plain link itself, "" for a cell that is no http(s) link),
 * <column>_destination_host, and <column>_provider / <column>_country when a row has one. Each is [name, the cell's value from the source cell].
 */
export function redirectColumns(column: string, values: string[]): [string, (v: string) => string][] {
  const filled = values.filter((v) => v.trim());
  const wrapped = filled.filter((v) => linkDestination(v)).length;
  if (!wrapped || (wrapped < 3 && wrapped / filled.length < 0.2)) return [];
  const memo = new Map<string, Link>();
  const link = (v: string) => memo.get(v) ?? memo.set(v, readLink(v)).get(v)!;
  const parts = ["destination", "destination_host", "provider", "country"] as const;
  return parts.filter((k) => k.startsWith("destination") || filled.some((v) => link(v)[k])).map((k) => [`${column}_${k}`, (v: string) => link(v)[k]]);
}
