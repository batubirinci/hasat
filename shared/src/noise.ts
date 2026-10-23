// ponytail: a hand list of auth, analytics, feature-flag and newsletter calls seen on real sites; include_noise shows them
const HOSTS =
  /(?:^|\.)(?:clerk\.accounts\.dev|statsig(?:api)?\.(?:com|net)|featuregates\.org|segment\.(?:io|com)|google-analytics\.com|analytics\.google\.com|googletagmanager\.com|doubleclick\.net|sentry\.io|intercom\.io|intercomcdn\.com|hotjar\.(?:com|io)|mixpanel\.com|amplitude\.com|launchdarkly\.com|posthog\.com|datadoghq\.(?:com|eu)|nr-data\.net|newrelic\.com|hubspot\.com|hs-analytics\.net|clarity\.ms|cloudflareinsights\.com)$/i;
const PATHS = /\/(?:v1\/(?:client|environment)|initialize|rgstr|[\w-]*statsig[\w-]*|newsletter[\w-]*|subscribe|signup|sign-up|csrf|track|collect|telemetry|beacon|heartbeat|_vercel\/insights|cdn-cgi)(?:\/|$)/i;

/** An endpoint that is a site's plumbing (sign-in, analytics, feature flags, newsletter), not its content. */
export function isNoise(urlPattern: string): boolean {
  try {
    const u = new URL(urlPattern);
    return HOSTS.test(u.hostname) || /^clerk\./i.test(u.hostname) || PATHS.test(u.pathname);
  } catch {
    return false;
  }
}
