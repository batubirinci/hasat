// ponytail: a hand list of auth, analytics, feature-flag, newsletter and cookie-consent calls seen on real sites (PostHog proxied as
// /ingest/e/ on openrouter.ai; a consent manager's config on survey.stackoverflow.co); include_noise shows them. A vendor's host and its
// subdomains: a name after a dash is another site (market-segment.com), so a vendor CDN named with one is listed itself (cdn-cookieyes.com)
const HOSTS =
  /(?:^|\.)(?:clerk\.accounts\.dev|statsig(?:api)?\.(?:com|net)|featuregates\.org|segment\.(?:io|com)|google-analytics\.com|analytics\.google\.com|googletagmanager\.com|doubleclick\.net|sentry\.io|intercom\.io|intercomcdn\.com|hotjar\.(?:com|io)|mixpanel\.com|amplitude\.com|launchdarkly\.com|posthog\.com|datadoghq\.(?:com|eu)|nr-data\.net|newrelic\.com|hubspot\.com|hs-analytics\.net|clarity\.ms|cloudflareinsights\.com|cookielaw\.org|onetrust\.com|cookiepro\.com|cookiebot\.com|usercentrics\.(?:eu|com)|didomi\.io|privacy-center\.org|trustarc\.com|truste(?:-svc)?\.com|quantcast\.(?:com|mgr\.consensu\.org)|consensu\.org|sourcepoint\.com|privacy-mgmt\.com|osano\.com|iubenda\.com|termly\.io|cookieyes\.com|cdn-cookieyes\.com|cookie-script\.com)$/i;
const CONSENT_HOST = /^(?:cmp\d*|consent)\.|\.(?:cmp\d*|consent)\./i; // cmp.example.com, consent.example.com, a.consent.b.com
const PATHS = /\/(?:v1\/(?:client|environment)|initialize|rgstr|[\w-]*statsig[\w-]*|newsletter[\w-]*|subscribe|sign-?up[\w-]*|csrf|track|collect|telemetry|beacon|heartbeat|_vercel\/insights|cdn-cgi|ingest\/(?:i\/v0\/)?(?:e|s|batch|decide|flags|engage|capture)|consents?|cookie-?consent(?:pub)?|cookie-?(?:banner|settings|preferences)|gdpr|ccpa|privacy-center|cmp)(?:\/|$)/i;

// the keys of IAB TCF data (the Global Vendor List and the vendor lists built from it), matched exactly and case-insensitively
const PURPOSE_KEYS = ["purposes", "legintpurposes", "flexiblepurposes", "specialpurposes", "specialfeatures"];
/**
 * Items that are consent data by their keys: purposes with vendors; a vendor's purposes with its legitimate-interest, flexible or special
 * purposes (two of the TCF purpose keys); or a vendorId with purposeIds / consentPurposes. Any other vendor- or purpose-like name (vendor,
 * purpose, vendor_name, consent_given) is a site's own data.
 */
const consentShape = (shape: Record<string, string>) => {
  const k = new Set(Object.keys(shape).map((x) => x.toLowerCase()));
  const has = (...names: string[]) => names.some((n) => k.has(n));
  return (k.has("purposes") && k.has("vendors")) || PURPOSE_KEYS.filter((n) => k.has(n)).length >= 2 || (k.has("vendorid") && has("purposeids", "consentpurposes", "legintpurposeids"));
};
/**
 * The registrable domain of a host by a simple rule: its last two labels, three when the last is a country code and the one before it a
 * generic second level (co.uk, com.au, co.jp, org.br…). An address, localhost or a single label stays as it is. ponytail: not the public suffix list.
 */
export function registrableDomain(host: string): string {
  const h = host.toLowerCase();
  if (/^[\d.]+$/.test(h) || h.startsWith("[") || !h.includes(".")) return h;
  const l = h.split(".");
  const third = l.length >= 3 && l[l.length - 1].length === 2 && /^(?:co|com|org|net|gov|edu|ac|or|ne|go)$/.test(l[l.length - 2]);
  return l.slice(third ? -3 : -2).join(".");
}

/** A response with at least this share of the page's own words is the page's content, whatever its URL or keys look like. */
export const OWN_CONTENT = 0.5;

/**
 * An endpoint that is a site's plumbing (sign-in, analytics, feature flags, newsletter, cookie consent), not its content. A named vendor's
 * host (an analytics or consent-manager service) is — unless the captured page is on that vendor's own domain (pageHost: a Datadog dashboard
 * calls datadoghq.com for its content). A path, a host name pattern (cmp., consent.) or consent-list keys (itemShape) only when the response
 * does not carry the page's own text (pageTextMatch under OWN_CONTENT): a site's /api/consents or /api/gdpr list that the page shows is its content.
 */
export function isNoise(urlPattern: string, itemShape?: Record<string, string>, pageTextMatch?: number, pageHost?: string): boolean {
  let u: URL | undefined;
  try {
    u = new URL(urlPattern);
  } catch {
    // not a URL: no host or path to judge
  }
  if (u && HOSTS.test(u.hostname) && !(pageHost && registrableDomain(pageHost) === registrableDomain(u.hostname))) return true;
  if ((pageTextMatch ?? 0) >= OWN_CONTENT) return false;
  if (itemShape && consentShape(itemShape)) return true;
  return !!u && (/^clerk\./i.test(u.hostname) || CONSENT_HOST.test(u.hostname) || PATHS.test(u.pathname));
}

// What is never JSON by its content type — the second line, after the body's first byte (nethook's jsonLike) when that could be read: media, models, playlists, documents, archives,
// wasm, pages, scripts, styles, protobuf, vector tiles, event streams (not octet-stream: S3 and GCS serve a JSON file as one)
const NOT_JSON_TYPE = /^(?:image|font|video|audio|model)\/|^text\/(?:html|css|javascript|event-stream)\b|^application\/(?:pdf|zip|x-zip[\w-]*|gzip|x-gzip|x-tar|x-7z-compressed|vnd\.rar|wasm|(?:x-)?javascript|ecmascript|x-ecmascript|(?:x-|vnd\.google\.)?protobuf|vnd\.mapbox-vector-tile|dash\+xml|vnd\.openxmlformats[\w.-]*|(?:vnd\.apple\.|x-)?mpegurl)\b|mpegurl$/i;
const MEDIA_EXT = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|mp4|webm|mov|m4v|m4s|ts|mp3|wav|ogg|m4a|m3u8|mpd|woff2?|ttf|otf|eot|pdf|zip|gz|tar|rar|7z|wasm|bin|glb|gltf|pbf|mvt|parquet|xlsx?)$/i;
const JSON_EXT = /\.(?:json|geojson|jsonl|ndjson)$/i;

/**
 * Could this response be JSON, judging by its content type and URL (the fallback when its first bytes could not be read)? A JSON content type
 * says yes (before any file name), as does a .json file. Otherwise a media, model, playlist, document, archive, wasm, page, script, style, protobuf,
 * vector-tile or event-stream content type says no, and so does a media or data-file extension — a big one is not "the page's content, too big to
 * keep". A binary download (application/octet-stream, or no type) whose URL has no such extension could be: S3 and GCS serve a JSON file that way.
 */
export function couldBeJson(url: string, contentType = ""): boolean {
  let path = "";
  try {
    path = new URL(url).pathname;
  } catch {
    // not a URL: judged by its content type alone
  }
  if (/json/i.test(contentType) || JSON_EXT.test(path)) return true;
  return !NOT_JSON_TYPE.test(contentType.trim()) && !MEDIA_EXT.test(path);
}

/**
 * Does capture_api count a response it did not keep (over 1 MB) as page content left behind? When its first byte could be read, that decides: only a
 * body starting with { or [ (jsonLike true) counts, never one that starts like anything else (false); when it could not be read (undefined), couldBeJson says.
 */
export const leftBehind = (r: { url: string; content_type?: string; jsonLike?: boolean }): boolean => (r.jsonLike === undefined ? couldBeJson(r.url, r.content_type) : r.jsonLike);
