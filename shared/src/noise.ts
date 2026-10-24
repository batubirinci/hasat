// ponytail: a hand list of auth, analytics, feature-flag, newsletter and cookie-consent calls seen on real sites (PostHog proxied as
// /ingest/e/ on openrouter.ai; a consent manager's config on survey.stackoverflow.co); include_noise shows them
const HOSTS =
  /(?:^|\.)(?:clerk\.accounts\.dev|statsig(?:api)?\.(?:com|net)|featuregates\.org|segment\.(?:io|com)|google-analytics\.com|analytics\.google\.com|googletagmanager\.com|doubleclick\.net|sentry\.io|intercom\.io|intercomcdn\.com|hotjar\.(?:com|io)|mixpanel\.com|amplitude\.com|launchdarkly\.com|posthog\.com|datadoghq\.(?:com|eu)|nr-data\.net|newrelic\.com|hubspot\.com|hs-analytics\.net|clarity\.ms|cloudflareinsights\.com|cookielaw\.org|onetrust\.com|cookiepro\.com|cookiebot\.com|usercentrics\.(?:eu|com)|didomi\.io|privacy-center\.org|trustarc\.com|truste(?:-svc)?\.com|quantcast\.(?:com|mgr\.consensu\.org)|consensu\.org|sourcepoint\.com|privacy-mgmt\.com|osano\.com|iubenda\.com|termly\.io|cookieyes\.com)$/i;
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
/** A response with at least this share of the page's own words is the page's content, whatever its URL or keys look like. */
export const OWN_CONTENT = 0.5;

/**
 * An endpoint that is a site's plumbing (sign-in, analytics, feature flags, newsletter, cookie consent), not its content. A named vendor's
 * host (an analytics or consent-manager service) always is. A path, a host name pattern (cmp., consent.) or consent-list keys (itemShape)
 * only when the response does not carry the page's own text (pageTextMatch under OWN_CONTENT): a site's /api/consents or /api/gdpr list that
 * the page shows is its content.
 */
export function isNoise(urlPattern: string, itemShape?: Record<string, string>, pageTextMatch?: number): boolean {
  let u: URL | undefined;
  try {
    u = new URL(urlPattern);
  } catch {
    // not a URL: no host or path to judge
  }
  if (u && HOSTS.test(u.hostname)) return true;
  if ((pageTextMatch ?? 0) >= OWN_CONTENT) return false;
  if (itemShape && consentShape(itemShape)) return true;
  return !!u && (/^clerk\./i.test(u.hostname) || CONSENT_HOST.test(u.hostname) || PATHS.test(u.pathname));
}

// what is never JSON by its content type: media, documents, archives, wasm, pages, scripts, styles, protobuf (not octet-stream: S3 and GCS serve a JSON file as one)
const NOT_JSON_TYPE = /^(?:image|font|video|audio)\/|^text\/(?:html|css|javascript)\b|^application\/(?:pdf|zip|x-zip[\w-]*|gzip|x-gzip|x-tar|x-7z-compressed|vnd\.rar|wasm|(?:x-)?javascript|ecmascript|x-ecmascript|(?:x-|vnd\.google\.)?protobuf)\b/i;
const MEDIA_EXT = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|mp4|webm|mov|m4v|mp3|wav|ogg|m4a|woff2?|ttf|otf|eot|pdf|zip|gz|tar|rar|7z|wasm|bin)$/i;
const JSON_EXT = /\.(?:json|geojson|jsonl|ndjson)$/i;

/**
 * Could this response be JSON? A JSON content type says yes (before any file name), as does a .json file. Otherwise an image, font, video,
 * audio, PDF, archive, wasm, page, script, style or protobuf content type says no, and so does a media file extension — a big one is not "the
 * page's content, too big to keep". A binary download (application/octet-stream, or no type) whose URL has no media extension could be: S3 and GCS
 * serve a JSON file that way.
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
