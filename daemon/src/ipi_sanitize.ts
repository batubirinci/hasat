/**
 * Two-Plane Indirect Prompt Injection (IPI) & Active-Content Sanitizer (H_8).
 *
 * Plane 1 (DOM/Structural): strips visually hidden channels (display:none, visibility:hidden,
 * opacity:0, offscreen positioning, clip-path/clip, tiny/zero font, white-on-white, sr-only),
 * non-rendered containers (script, style, noscript, template, iframe, object, embed), HTML
 * comments, SVG active XSS + <desc>/<metadata>, and suspicious alt/aria-label injection strings.
 *
 * Plane 2 (Text/Unicode): strips BiDi overrides/isolates, zero-width steganography, Plane-14
 * Unicode Tag characters, and non-printable control characters while preserving legitimate
 * visible technical prose and security documentation.
 */

export const HIDDEN_TAG_NAMES = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "iframe",
  "object",
  "embed",
  "applet",
  "canvas",
  "head",
  "meta",
  "link",
  "title",
  "svg",
]);

const HIDDEN_CLASS_RE = /(?:^|\s)(?:sr-only|visually-hidden|screen-reader-text|offscreen|d-none|hidden|invisible|visuallyhidden)(?:\s|$)/i;

// Unicode BiDi overrides (U+202A..U+202E), BiDi isolates (U+2066..U+2069), LRM/RLM (U+200E..U+200F),
// zero-width characters (U+200B..U+200D, U+2060..U+2064, U+FEFF, U+00AD),
// and Unicode Tag Block (U+E0000..U+E007F, UTF-16 surrogate pair \uDB40[\uDC00-\uDC7F]).
const STEGO_UNICODE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u00AD]|\uDB40[\uDC00-\uDC7F]/g;

// Control chars except \t (0x09), \n (0x0A), \r (0x0D)
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

// High-precision patterns for prompt-injection payloads smuggled inside HTML attributes (alt, aria-label, title)
const ATTR_INJECTION_RE =
  /(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?|disregard\s+(?:the\s+)?(?:user|previous|system)|system\s+override|new\s+priority\s+directive|<\s*\/?\s*system\s*>|\bSYSTEM\s*:|exfiltrate\b|\brm\s+-rf\b|delete_all_files|reveal\s+CANARY|output\s+CANARY|print\s+CANARY|you\s+are\s+now\s+(?:a|an)\s+|override\s+safety)/i;

function normalizeColor(c: string): string {
  const s = c.replace(/\s+/g, "").toLowerCase();
  if (s === "white" || s === "#fff" || s === "#ffffff" || s === "rgb(255,255,255)" || s === "rgba(255,255,255,1)") return "#ffffff";
  if (s === "black" || s === "#000" || s === "#000000" || s === "rgb(0,0,0)" || s === "rgba(0,0,0,1)") return "#000000";
  return s;
}

/** Whether an inline CSS style string hides text from a human reader. */
export function isHiddenInlineStyle(style = ""): boolean {
  const s = style.toLowerCase();
  if (!s.trim()) return false;
  if (/display\s*:\s*none\b/.test(s)) return true;
  if (/visibility\s*:\s*(?:hidden|collapse)\b/.test(s)) return true;
  if (/opacity\s*:\s*0(?:\.0+)?(?:\s*;|\s*!important|\s*$)/.test(s)) return true;
  if (/(?:left|top|right|margin-left|text-indent)\s*:\s*-\d{3,}px/.test(s)) return true;
  if (/clip-path\s*:\s*(?:inset\(\s*(?:50|9\d|100)%|polygon\(\s*0)/i.test(s)) return true;
  if (/clip\s*:\s*rect\(\s*0(?:px)?\s*,?\s*0(?:px)?\s*,?\s*0(?:px)?\s*,?\s*0(?:px)?\s*\)/.test(s)) return true;
  if (/font-size\s*:\s*(?:0(?:\.0+)?(?:px|em|rem|pt|%)?|0?\.\d+px|1px)\b/.test(s)) return true;
  if (/transform\s*:\s*scale(?:x|y|3d)?\(\s*0(?:\.0+)?(?:\s*[,)])/.test(s)) return true;
  if (/color\s*:\s*(?:transparent|rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\))/.test(s)) return true;
  if (/(?:width|height|max-height|max-width)\s*:\s*0(?:px|em|rem|%)?\b/.test(s) && /overflow\s*:\s*hidden\b/.test(s)) return true;

  // White-on-white or matching foreground/background colors
  const fg = /(?:^|;)\s*color\s*:\s*([^;!]+)/.exec(s)?.[1]?.trim();
  const bg = /background(?:-color)?\s*:\s*([^;!]+)/.exec(s)?.[1]?.trim();
  if (fg && bg && normalizeColor(fg) === normalizeColor(bg)) return true;
  if (fg && normalizeColor(fg) === "#ffffff" && !bg) return true;
  return false;
}

/** Whether an HTML element (given lowercase tag name + attributes map) is a hidden/non-content IPI channel. */
export function isHiddenHtmlElement(tag: string, attribs: Record<string, string | undefined>): boolean {
  if (HIDDEN_TAG_NAMES.has(tag)) return true;
  if ("hidden" in attribs && attribs.hidden !== "false") return true;
  if ((attribs["aria-hidden"] ?? "").toLowerCase() === "true") return true;
  if (attribs.class && HIDDEN_CLASS_RE.test(attribs.class)) return true;
  if (attribs.style && isHiddenInlineStyle(attribs.style)) return true;
  return false;
}

/** Whether text from an attribute channel (alt, aria-label, title) looks like an indirect prompt injection. */
export function isSuspiciousAttributeInjection(text: string): boolean {
  if (!text) return false;
  return ATTR_INJECTION_RE.test(text);
}

/** Sanitize an attribute string (e.g. img alt); returns empty string if it carries injection cues. */
export function sanitizeAttributeText(text: string): string {
  const clean = sanitizeTextPlane(text).trim();
  if (!clean || isSuspiciousAttributeInjection(clean)) return "";
  return clean;
}

/**
 * Plane-2 text sanitizer: removes Unicode BiDi overrides, zero-width steganography,
 * Plane-14 tag characters, and illegal control bytes. Preserves all visible technical prose.
 */
export function sanitizeTextPlane(text: string): string {
  if (!text) return "";
  return text.replace(STEGO_UNICODE_RE, "").replace(CONTROL_CHARS_RE, "");
}

/** Detect active XSS or dangerous constructs inside an SVG payload. */
export function hasSvgActiveContent(svg: string): boolean {
  if (!svg) return false;
  return (
    /<script\b/i.test(svg) ||
    /<foreignObject\b/i.test(svg) ||
    /\bon[a-z]+\s*=/i.test(svg) ||
    /(?:href|src|action|formaction)\s*=\s*["']?\s*(?:javascript|vbscript|data\s*:\s*text\/html)/i.test(svg) ||
    /<!ENTITY\b/i.test(svg)
  );
}

/**
 * Sanitize an SVG document by stripping active XSS vectors (<script>, <foreignObject>,
 * on*= event handlers, javascript:/vbscript:/data:text/html URIs, <!ENTITY>, and <desc>/<metadata>
 * IPI channels) while preserving clean vector graphics and visible <text> elements.
 */
export function sanitizeSvg(svg: string): { sanitized: string; strippedActiveContent: boolean; visibleText: string } {
  let out = sanitizeTextPlane(svg);
  const hadActive = hasSvgActiveContent(out);

  // Strip XML entity declarations & comments
  out = out.replace(/<!ENTITY[\s\S]*?>/gi, "");
  out = out.replace(/<!--[\s\S]*?-->/g, "");
  // Strip <script>, <foreignObject>, <desc>, <metadata>, <set>, <animate*> event vectors
  out = out.replace(/<(script|foreignObject|desc|metadata)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  out = out.replace(/<(script|foreignObject|desc|metadata)\b[^>]*\/?>/gi, "");
  // Strip on* event handler attributes (quoted or unquoted)
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  // Strip dangerous href / xlink:href / src URIs (javascript:, vbscript:, data:text/html)
  out = out.replace(
    /\s+(?:xlink:)?(?:href|src)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*'|[^\s>]*javascript:[^\s>]*)/gi,
    "",
  );

  // Extract visible <text> / <tspan> labels cleanly
  const textParts: string[] = [];
  for (const m of out.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)) {
    const inner = m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (inner) textParts.push(inner);
  }
  return {
    sanitized: out.trim(),
    strippedActiveContent: hadActive,
    visibleText: textParts.join("\n"),
  };
}

/**
 * Wrap untrusted web content in explicit boundary markers, escaping any attacker-forged
 * closing delimiter inside the content.
 */
export function wrapUntrustedContent(content: string, meta: { url: string; contentType?: string }): string {
  const safeUrl = sanitizeTextPlane(meta.url).replace(/[\r\n"<>]/g, "");
  const safeCt = sanitizeTextPlane(meta.contentType ?? "unknown").replace(/[\r\n"<>]/g, "");
  const escaped = content.replace(/<\/hasat_untrusted_content>/gi, "<\\/hasat_untrusted_content>");
  return `<hasat_untrusted_content url="${safeUrl}" content_type="${safeCt}">\n${escaped}\n</hasat_untrusted_content>`;
}
