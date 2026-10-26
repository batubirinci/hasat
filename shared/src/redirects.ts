import type { Cell } from "./cell";

/**
 * Tracking / redirect links (JustWatch's e.justwatch.com/a?r=…, Facebook's l.php?u=…, Google's /url?q=…, affiliate hops) read for the
 * address they lead to — from the link alone, no request is made. t.co, bit.ly and other short links hold no address: they stay as they are.
 * An unencoded inner address is cut by the outer link's own syntax: it loses "+" (read as a space) and whatever follows an inner "&" or "#".
 */

/** An absolute http(s) URL without user:password (https://www.netflix.com@evil.test/ is evil.test, and must not read as Netflix), else undefined. */
function httpUrl(s: string): URL | undefined {
  if (!/^https?:\/\/[^\s/?#]/i.test(s)) return undefined;
  try {
    const u = new URL(s);
    u.username = u.password = "";
    return u;
  } catch {
    return undefined;
  }
}

/** An address percent-encoded once more than its parameter ("https%3A%2F%2F…") is decoded once more. */
function decoded(s: string): string {
  if (!/^https?%3A/i.test(s)) return s;
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** base64 or base64url, padded or not ("+" that a query turned into " " is put back), as UTF-8 text; undefined when it is not base64. */
function base64(s: string): string | undefined {
  const t = s.trim().replace(/ /g, "+").replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(t + "=".repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0)));
  } catch {
    return undefined;
  }
}

const param = (name: string) => (u: URL) => httpUrl(decoded(u.searchParams.get(name)?.trim() ?? ""));

/** Redirect services, each with the parameter (or path) that holds the address: only that one is read, never a look-alike next to it. */
const WRAPPERS: { host: RegExp; path?: RegExp; to: (u: URL) => URL | undefined }[] = [
  { host: /(?:^|\.)justwatch\.com$/, path: /^\/a$/, to: param("r") },
  { host: /^(?:l|lm)\.facebook\.com$/, to: param("u") },
  { host: /^l\.instagram\.com$/, to: param("u") },
  { host: /^(?:www\.)?google\.(?:[a-z]{2,3}|com?\.[a-z]{2})$/, path: /^\/url$/, to: (u) => param("q")(u) ?? param("url")(u) },
  { host: /^(?:www\.|m\.)?youtube\.com$/, path: /^\/redirect$/, to: param("q") },
  { host: /^out\.reddit\.com$/, to: param("url") },
  { host: /\.safelinks\.protection\.outlook\.com$/, to: param("url") },
  { host: /^(?:www\.|html\.)?duckduckgo\.com$/, path: /^\/l\/?$/, to: param("uddg") },
  // Bing: u = "a1" + the address in base64url
  { host: /^(?:www\.)?bing\.com$/, path: /^\/ck\/a$/, to: (u) => httpUrl(base64(u.searchParams.get("u")?.replace(/^a1/, "") ?? "") ?? "") },
  { host: /^click\.linksynergy\.com$/, to: param("murl") },
  { host: /^(?:www\.)?awin1\.com$/, path: /^\/cread\.php$/, to: param("ued") },
  // Partnerize: …/destination:<address> in the path
  { host: /^prf\.hn$/, path: /^\/click\//, to: (u) => { const i = u.href.indexOf("/destination:"); return i < 0 ? undefined : httpUrl(decoded(u.href.slice(i + 13))); } },
  { host: /^href\.li$/, to: (u) => httpUrl(decoded(u.search.slice(1))) },
  // urldefense v3: /v3/__<address>__;… (indexOf, not a regex: a long cell stays linear); "*" stands for characters listed after it: left alone
  { host: /^urldefense\.com$/, path: /^\/v3\/__/, to: (u) => { const s = u.href; const i = s.indexOf("/v3/__") + 6; const j = s.indexOf("__;", i); return j < 0 || s.slice(i, j).includes("*") ? undefined : httpUrl(s.slice(i, j)); } },
  // urldefense v2: u = "https-3A__example.com_a-5Fb" (https://example.com/a_b)
  { host: /^urldefense\.proofpoint\.com$/, path: /^\/v2\/url$/, to: (u) => httpUrl(decoded((u.searchParams.get("u") ?? "").replace(/_/g, "/").replace(/-/g, "%"))) },
];
const wrapper = (u: URL) => WRAPPERS.find((w) => w.host.test(u.hostname) && (!w.path || w.path.test(u.pathname)));

/**
 * Parameters that hold an address on a site's own redirect page (/out?url=, /go?link=); matched without case, "_" or "-". Many pages use them
 * for something else (a tool's ?url=, a login's ?redirect_url=), so they count only at the endpoint the column rule trusts.
 */
const PARAMS = new Set(["r", "u", "url", "target", "dest", "destination", "redirect", "redirecturl", "link", "goto", "out"]);
/** Never a redirect: share and submit forms, image resizers, sign-in and OAuth pages carry an address that is not where the link leads. */
const NOT_REDIRECT_PATH = /\/(?:sharer|share|sharearticle|intent|submit|login|log-in|signin|sign-in|oauth2?|authorize|_next|_vercel|_ipx|cdn-cgi|image|images|img|resize|resizer|thumbnail|thumb)(?=[/.]|$)/i;
const NOT_REDIRECT_HOST = /(?:^|\.)(?:weserv\.nl|wsrv\.nl)$/;
const endpointOf = (u: URL) => u.hostname + u.pathname;

function generic(u: URL): URL | undefined {
  if (NOT_REDIRECT_HOST.test(u.hostname) || NOT_REDIRECT_PATH.test(u.pathname)) return undefined;
  for (const [k, v] of u.searchParams) {
    const to = PARAMS.has(k.toLowerCase().replace(/[_-]/g, "")) && httpUrl(decoded(v.trim()));
    if (to) return to;
  }
  return undefined;
}

/** The link and the addresses it leads to, nested wrappers unwrapped up to 3 times; generic parameters only at endpoint. */
function chain(v: string, endpoint?: string): URL[] {
  const url = httpUrl(v.trim());
  if (!url) return [];
  const hops = [url];
  // no address inside ("http", or "aHR0c": http in base64): the common plain link, without searching it
  if (!/http|aHR0c/i.test(v.slice(7))) return hops;
  for (let i = 0; i < 3; i++) {
    const at = hops[hops.length - 1];
    const w = wrapper(at);
    const next = w ? w.to(at) : endpoint !== undefined && endpointOf(at) === endpoint ? generic(at) : undefined;
    if (!next) break;
    hops.push(next);
  }
  return hops;
}

/**
 * The http(s) address a tracking / redirect link leads to; undefined when v is no such link. A known service's link always counts; a site's
 * own redirect page (generic parameters) only at endpoint (host + path, as redirectColumns finds it).
 */
export function linkDestination(v: string, endpoint?: string): string | undefined {
  const hops = chain(v, endpoint);
  return hops.length > 1 ? hops[hops.length - 1].href : undefined;
}

/** Well-known streaming and shopping sites by host (never by path or user name); a path test where one host serves two. */
const AMAZON = /(?:^|\.)amazon\.(?:[a-z]{2,3}|com?\.[a-z]{2})$/;
const PROVIDERS: [RegExp, string, RegExp?][] = [
  [/^watch\.amazon\.com$/, "Amazon Video"],
  [AMAZON, "Prime Video", /^\/gp\/video\//],
  [AMAZON, "Amazon"],
  [/(?:^|\.)primevideo\.com$/, "Prime Video"],
  [/(?:^|\.)netflix\.com$/, "Netflix"],
  [/^tv\.apple\.com$/, "Apple TV"], // Apple TV+ (subscription) and the Apple TV store (rent / buy) share the host
  [/^itunes\.apple\.com$/, "Apple (iTunes)"],
  [/(?:^|\.)disneyplus\.com$/, "Disney+"],
  [/(?:^|\.)(?:max|hbomax)\.com$/, "Max"],
  [/(?:^|\.)hulu\.com$/, "Hulu"],
  [/(?:^|\.)paramountplus\.com$/, "Paramount+"],
  [/(?:^|\.)peacocktv\.com$/, "Peacock"],
  [/(?:^|\.)(?:youtube\.com|youtu\.be)$/, "YouTube"],
  [/^play\.google\.com$/, "Google Play"],
  [/(?:^|\.)plex\.tv$/, "Plex"],
  [/(?:^|\.)crunchyroll\.com$/, "Crunchyroll"],
  [/(?:^|\.)mubi\.com$/, "MUBI"],
  [/(?:^|\.)tubitv\.com$/, "Tubi"],
  [/(?:^|\.)pluto\.tv$/, "Pluto TV"],
  [/(?:^|\.)(?:vudu\.com|athome\.fandango\.com)$/, "Fandango at Home"],
  [/(?:^|\.)blutv\.com$/, "BluTV"],
  [/(?:^|\.)exxen\.com$/, "Exxen"],
  [/(?:^|\.)gain\.tv$/, "Gain"],
  [/(?:^|\.)tabii\.com$/, "tabii"],
  [/(?:^|\.)puhutv\.com$/, "puhutv"],
  [/(?:^|\.)ebay\.(?:[a-z]{2,3}|com?\.[a-z]{2})$/, "eBay"],
  [/(?:^|\.)walmart\.com$/, "Walmart"],
  [/(?:^|\.)etsy\.com$/, "Etsy"],
  [/(?:^|\.)aliexpress\.(?:com|us)$/, "AliExpress"],
  [/(?:^|\.)bestbuy\.com$/, "Best Buy"],
  [/(?:^|\.)target\.com$/, "Target"],
  [/(?:^|\.)barnesandnoble\.com$/, "Barnes & Noble"],
  [/(?:^|\.)trendyol\.com$/, "Trendyol"],
  [/(?:^|\.)hepsiburada\.com$/, "Hepsiburada"],
];

/** The provider a link's host is (Netflix, Prime Video, Amazon…), undefined for any other. */
export function linkProvider(v: string): string | undefined {
  const url = httpUrl(v.trim());
  return url && PROVIDERS.find(([host, , path]) => host.test(url.hostname) && (!path || path.test(url.pathname)))?.[1];
}

/** The offer a JustWatch click-out describes in cx (base64 JSON, Snowplow contexts): the clickout_context, at whatever depth it sits. */
function clickout(j: unknown, depth = 0): Record<string, unknown> | undefined {
  if (!j || typeof j !== "object" || depth > 6) return undefined;
  const o = j as Record<string, unknown>;
  if (typeof o.schema === "string" && o.schema.includes("clickout_context") && o.data && typeof o.data === "object") return o.data as Record<string, unknown>;
  if ("monetizationType" in o || ("provider" in o && "providerId" in o)) return o;
  for (const v of Object.values(o)) {
    const found = clickout(v, depth + 1);
    if (found) return found;
  }
  return undefined;
}
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The derived cells of a link, keyed by the suffix of their column. */
type Link = { destination: string; destination_host: string; provider: string; monetization: string; presentation: string; price: number | ""; currency: string; country: string };
const NONE: Link = { destination: "", destination_host: "", provider: "", monetization: "", presentation: "", price: "", currency: "", country: "" };

function readLink(v: string, endpoint?: string): Link {
  const hops = chain(v, endpoint);
  if (!hops.length) return NONE;
  const to = hops[hops.length - 1];
  // a JustWatch click-out anywhere in the chain (also inside Google's /url) says the offer: provider, type, price, country
  const jw = hops.find((u) => /(?:^|\.)justwatch\.com$/.test(u.hostname) && u.pathname === "/a");
  let offer: Record<string, unknown> = {};
  try {
    offer = (jw && clickout(JSON.parse(base64(jw.searchParams.get("cx") ?? "") ?? ""))) || {};
  } catch {
    // not JSON: the host table and uct_country
  }
  const type = text(offer.monetizationType).toLowerCase();
  const country = text(offer.country) || (jw?.searchParams.get("uct_country") ?? "");
  return {
    destination: to.href,
    destination_host: to.hostname,
    provider: text(offer.provider) || (linkProvider(to.href) ?? ""),
    monetization: type === "flatrate" ? "subscription" : type,
    presentation: text(offer.presentationType).replace(/^_/, ""),
    price: typeof offer.priceCent === "number" ? offer.priceCent / 100 : "",
    currency: text(offer.currency),
    country: /^[a-z]{2}$/i.test(country) ? country.toUpperCase() : "",
  };
}

/**
 * The columns to add after a column of links, when it is one of tracking / redirect links: most of its filled cells are http(s) links; at
 * least half are wrappers, at least 3 of them or all; and most wrappers are of one service or one endpoint (host + path) — a site's own
 * redirect page counts only as that endpoint. <column>_destination is where each link leads (the unwrapped address; a plain link itself;
 * "" for a cell that is no http(s) link) and <column>_destination_host its host; <column>_provider, _monetization, _presentation, _price,
 * _currency and _country come when a row has one. Each is [name, the cell's value from the source cell].
 * ponytail: a column near the thresholds can get the columns in one run and not in the next.
 */
export function redirectColumns(column: string, values: string[]): [string, (v: string) => Cell][] {
  const filled = values.map((v) => v.trim()).filter(Boolean);
  const links = filled.filter((v) => /^https?:\/\//i.test(v));
  if (links.length * 2 <= filled.length) return [];
  const ends = new Map<string, number>();
  for (const v of links) {
    const url = /http|aHR0c/i.test(v.slice(7)) ? httpUrl(v) : undefined;
    if (!url) continue;
    const w = wrapper(url);
    const end = w ? (w.to(url) ? `known:${WRAPPERS.indexOf(w)}` : undefined) : generic(url) ? endpointOf(url) : undefined;
    if (end) ends.set(end, (ends.get(end) ?? 0) + 1);
  }
  const wrapped = [...ends.values()].reduce((a, b) => a + b, 0);
  const [endpoint, most] = [...ends].reduce((a, b) => (b[1] > a[1] ? b : a), ["", 0]);
  if (wrapped * 2 < filled.length || (wrapped < 3 && wrapped < filled.length) || most * 2 <= wrapped) return [];
  const memo = new Map<string, Link>();
  const link = (v: string) => memo.get(v) ?? memo.set(v, readLink(v, endpoint.startsWith("known:") ? undefined : endpoint)).get(v)!;
  const parts = ["destination", "destination_host", "provider", "monetization", "presentation", "price", "currency", "country"] as const;
  return parts.filter((k) => k.startsWith("destination") || filled.some((v) => link(v)[k] !== "")).map((k) => [`${column}_${k}`, (v: string) => link(v)[k]]);
}
