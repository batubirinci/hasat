// ponytail: a hand list of auth, analytics, feature-flag, newsletter and cookie-consent calls seen on real sites (PostHog proxied as
// /ingest/e/ on openrouter.ai; a consent manager's config on survey.stackoverflow.co); include_noise shows them
const HOSTS =
  /(?:^|\.)(?:clerk\.accounts\.dev|statsig(?:api)?\.(?:com|net)|featuregates\.org|segment\.(?:io|com)|google-analytics\.com|analytics\.google\.com|googletagmanager\.com|doubleclick\.net|sentry\.io|intercom\.io|intercomcdn\.com|hotjar\.(?:com|io)|mixpanel\.com|amplitude\.com|launchdarkly\.com|posthog\.com|datadoghq\.(?:com|eu)|nr-data\.net|newrelic\.com|hubspot\.com|hs-analytics\.net|clarity\.ms|cloudflareinsights\.com|cookielaw\.org|onetrust\.com|cookiepro\.com|cookiebot\.com|usercentrics\.(?:eu|com)|didomi\.io|privacy-center\.org|trustarc\.com|truste(?:-svc)?\.com|quantcast\.(?:com|mgr\.consensu\.org)|consensu\.org|sourcepoint\.com|privacy-mgmt\.com|osano\.com|iubenda\.com|termly\.io|cookieyes\.com)$/i;
const CONSENT_HOST = /^(?:cmp\d*|consent)\.|\.(?:cmp\d*|consent)\./i; // cmp.example.com, consent.example.com, a.consent.b.com
const PATHS = /\/(?:v1\/(?:client|environment)|initialize|rgstr|[\w-]*statsig[\w-]*|newsletter[\w-]*|subscribe|sign-?up[\w-]*|csrf|track|collect|telemetry|beacon|heartbeat|_vercel\/insights|cdn-cgi|ingest\/(?:i\/v0\/)?(?:e|s|batch|decide|flags|engage|capture)|consents?|cookie-?consent(?:pub)?|cookie-?(?:banner|settings|preferences)|gdpr|ccpa|privacy-center|cmp)(?:\/|$)/i;

// the families of words a consent list's items use (an IAB vendor list: purposes, legIntPurposes, vendors…); two families make it one
const CONSENT_KEYS = [/purpose/i, /vendor/i, /consent/i];
// ponytail: item keys only (the first item's shape), and two families of words; a consent API with other words needs its host or path above
const consentShape = (shape: Record<string, string>) => CONSENT_KEYS.filter((re) => Object.keys(shape).some((k) => re.test(k))).length >= 2;

/**
 * An endpoint that is a site's plumbing (sign-in, analytics, feature flags, newsletter, cookie consent), not its content: by its
 * URL, or by its items' keys (itemShape: purposes + vendors / consent records served from the site's own path).
 */
export function isNoise(urlPattern: string, itemShape?: Record<string, string>): boolean {
  if (itemShape && consentShape(itemShape)) return true;
  try {
    const u = new URL(urlPattern);
    return HOSTS.test(u.hostname) || /^clerk\./i.test(u.hostname) || CONSENT_HOST.test(u.hostname) || PATHS.test(u.pathname);
  } catch {
    return false;
  }
}

const BINARY_TYPE = /^(?:image|font|video|audio)\/|^(?:application|binary)\/(?:octet-stream|pdf|zip|x-zip[\w-]*|gzip|x-gzip|x-tar|x-7z-compressed|vnd\.rar|wasm)\b/i;
const MEDIA_EXT = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|mp4|webm|mov|m4v|mp3|wav|ogg|m4a|woff2?|ttf|otf|eot|pdf|zip|gz|tar|rar|7z|wasm|bin)$/i;
const JSON_EXT = /\.(?:json|geojson|jsonl|ndjson)$/i;

/**
 * Could this response be JSON? An image, font, video, audio, PDF, archive, wasm or binary download is not, by its content type or its
 * file extension — a big one is not "the page's content, too big to keep". A .json file served as a binary download (S3) still could be.
 */
export function couldBeJson(url: string, contentType = ""): boolean {
  let path = "";
  try {
    path = new URL(url).pathname;
  } catch {
    // not a URL: judged by its content type alone
  }
  if (JSON_EXT.test(path)) return true;
  return !BINARY_TYPE.test(contentType.trim()) && !MEDIA_EXT.test(path);
}
