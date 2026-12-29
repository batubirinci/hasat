import type { ImagesOptions, Row } from "@hasat/shared";
import { abs, norm } from "./dom";

/**
 * An image of a page. declared = the width a srcset's w descriptor gives its URL; hint = the class of the element (and of an img's
 * parent); bytes = an svg / ico's size from the page's resource timing, when the browser tells it. They feed the images options, not the row.
 */
export type FoundImage = { url: string; width: number; height: number; alt: string; source: "img" | "background" | "meta"; declared?: number; hint?: string; bytes?: number };

/**
 * A srcset's candidates: [url, descriptor value (0 when none), whether it is a w (width) descriptor]. Parsed like the HTML spec: a URL is
 * a run of non-spaces (commas inside it, as in CDN URLs, are kept; trailing ones end it), its descriptors go to the next comma.
 */
const candidates = (srcset: string | null): [string, number, boolean][] =>
  [...(srcset ?? "").matchAll(/([^\s,]\S*?)(?:,+(?=\s|$)|(?=\s|$)([^,]*))/g)].map(([, url, d = ""]) => [url, parseFloat(d) || 0, /w\s*$/i.test(d)]);

/** The largest candidate of a srcset (by its w or x descriptor; the first when there are none). */
export function largestSrc(srcset: string | null): string {
  let best = "";
  let size = -1;
  for (const [url, n] of candidates(srcset)) if (n > size) [best, size] = [url, n];
  return best;
}

/**
 * Every image of the page: img (src, srcset, lazy data-src / data-lazy-src / data-original / data-srcset), picture sources,
 * inline or computed CSS backgrounds and og:image / twitter:image. http(s) only (no data: placeholders), once per URL.
 * Sizes come from the loaded image, else the width/height attributes; unknown sizes are measured by loading the image
 * (≤ 200 of them, ≤ measureMs in total; 0 skips measuring).
 */
export async function collectImages(doc: Document, measureMs = 3000): Promise<FoundImage[]> {
  const found = new Map<string, FoundImage>();
  const add = (raw: string | null | undefined, source: FoundImage["source"], alt = "", width = 0, height = 0, hint = "") => {
    const v = raw?.trim();
    if (!v || v.startsWith("data:")) return;
    const url = abs(doc, v);
    if (!/^https?:\/\//i.test(url)) return;
    const cur = found.get(url);
    if (!cur) found.set(url, { url, width, height, alt, source, ...(hint.trim() ? { hint: hint.trim() } : {}) });
    else if (!cur.width && width) Object.assign(cur, { width, height });
  };
  const cls = (e: Element | null) => e?.getAttribute("class") ?? "";
  for (const img of doc.querySelectorAll("img")) {
    const alt = norm(img.getAttribute("alt"));
    const w = Number(img.getAttribute("width")) || 0;
    const h = Number(img.getAttribute("height")) || 0;
    const hint = `${cls(img)} ${cls(img.parentElement)}`;
    for (const a of ["data-src", "data-lazy-src", "data-original"]) add(img.getAttribute(a), "img", alt, w, h, hint);
    add(largestSrc(img.getAttribute("data-srcset")), "img", alt, 0, 0, hint);
    add(largestSrc(img.getAttribute("srcset")), "img", alt, 0, 0, hint);
    add(img.currentSrc || img.getAttribute("src"), "img", alt, img.naturalWidth || w, img.naturalHeight || h, hint);
  }
  for (const s of doc.querySelectorAll("picture source[srcset]")) add(largestSrc(s.getAttribute("srcset")), "img");
  for (const el of [...doc.querySelectorAll("body *")].slice(0, 5000)) {
    const bg = (el as HTMLElement).style?.backgroundImage || doc.defaultView?.getComputedStyle(el).backgroundImage || "";
    for (const m of bg.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) add(m[1], "background", "", 0, 0, cls(el));
  }
  for (const m of doc.querySelectorAll('meta[property="og:image"], meta[name="og:image"], meta[name="twitter:image"], meta[property="twitter:image"]')) add(m.getAttribute("content"), "meta");
  const declared = new Map<string, number>();
  for (const el of doc.querySelectorAll("img[srcset], img[data-srcset], picture source[srcset]"))
    for (const a of ["srcset", "data-srcset"]) for (const [u, n, isW] of candidates(el.getAttribute(a))) if (isW && n) declared.set(abs(doc, u), n);
  const all = [...found.values()];
  for (const i of all) {
    if (declared.has(i.url)) i.declared = declared.get(i.url);
    const timing = /\.(?:svg|ico)$/i.test(pathOf(i.url)) ? (doc.defaultView?.performance?.getEntriesByName?.(i.url)[0] as PerformanceResourceTiming | undefined) : undefined;
    if (timing?.decodedBodySize) i.bytes = timing.decodedBodySize; // 0 for a cross-origin file without Timing-Allow-Origin: not known
  }
  if (measureMs > 0) await measure(all.filter((i) => !i.width).slice(0, 200), measureMs);
  return all;
}

function measure(images: FoundImage[], ms: number): Promise<unknown> {
  const loads = images.map(
    (i) =>
      new Promise<void>((done) => {
        const im = new Image();
        im.onload = () => {
          Object.assign(i, { width: im.naturalWidth, height: im.naturalHeight });
          done();
        };
        im.onerror = () => done();
        im.src = i.url;
      }),
  );
  return Promise.race([Promise.all(loads), new Promise((r) => setTimeout(r, ms))]);
}

/** icon ≤ 64 px, small < 300, medium < 800, large; unknown without a size. */
export function sizeCategory(w: number, h: number): string {
  const m = Math.max(w, h);
  return !m ? "unknown" : m <= 64 ? "icon" : m < 300 ? "small" : m < 800 ? "medium" : "large";
}

/**
 * Groups images by size: an image joins the first group whose first image is within ±15% in width and height, else starts
 * a group named by its size ("300x200"). reps is the run's list of groups, extended in place (streaming-friendly).
 */
export function sizeGroup(reps: [number, number][], w: number, h: number): string {
  if (!w || !h) return "unknown";
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.15 * b;
  const g = reps.find(([gw, gh]) => near(w, gw) && near(h, gh)) ?? (reps.push([w, h]), [w, h]);
  return `${g[0]}x${g[1]}`;
}

/** An image as a row: url, width, height, alt, page, group, size, source. */
export const imageRow = (i: FoundImage, page: string, reps: [number, number][]): Row => ({
  url: i.url,
  width: i.width ? String(i.width) : "",
  height: i.height ? String(i.height) : "",
  alt: i.alt,
  page,
  group: sizeGroup(reps, i.width, i.height),
  size: sizeCategory(i.width, i.height),
  source: i.source,
});

const pathOf = (url: string) => {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return url;
  }
};
const widthOf = (i: FoundImage) => i.width || i.declared || 0;

// ponytail: the query params CDNs size and convert by (imgix, Cloudinary's fetch, Shopify, WordPress, Dribbble) — a path-based transform
// other than /WxH/ (Cloudinary's /w_400,c_fill/) keeps its variants apart; add its pattern when a site needs it
const SIZE_PARAM = /^(?:w|h|s|sz|size|width|height|wid|hei|resize|format|fm|fmt|auto|fit|crop|q|quality|qlt|dpr|scale|compress|cs|vertical|ar)$/i;
// …and only with a value that is a size or an image format: 400, 1.5, 300px, 1200x900, Dribbble's crop 262x0-5498x3927, 16:9, webp —
// Google's thumbnails (q=tbn:…), a ticker (s=AAPL) or a language (format=de) are another image
const SIZE_VALUE = /^(?:\d+(?:\.\d+)?(?:px|w|x)?|\d+x\d+(?:-\d+x\d+)?|\d+[,:]\d+|webp|avif|jpe?g|png|gif|auto)$/i;
/**
 * An image URL without its size and format — the query params that set them, a WxH path segment (/400x300/), WordPress's -WxH file suffix,
 * a Wikimedia thumb's NNNpx- prefix: the key of one image's variants.
 */
export function assetKey(url: string): string {
  try {
    const u = new URL(url);
    const query = new URLSearchParams([...u.searchParams].filter(([k, v]) => !(SIZE_PARAM.test(k) && SIZE_VALUE.test(v))));
    query.sort();
    u.search = query.toString();
    u.pathname = u.pathname
      .split("/")
      .filter((seg) => !/^\d+x\d+$/i.test(seg))
      .join("/")
      .replace(/-\d+x\d+(?=\.\w+$)/, "")
      .replace(/\/\d+px-(?=[^/]+$)/, "/");
    u.hash = "";
    return u.href;
  } catch {
    return url;
  }
}

// whole words: Dribbble's /userupload/ holds every shot, /users/<id>/avatars/ its avatars
const AVATAR = /(?:^|[^a-z])(?:avatars?|profiles?)(?:[^a-z]|$)/i;
const USER = /(?:^|[^a-z])users?(?:[^a-z]|$)/i;
const ICON = /(?:^|[^a-z])(?:fav)?(?:icons?|logos?|sprites?)(?:[^a-z]|$)/i;
/**
 * An avatar: avatar or profile in its class, alt or path on an image under 300 px or square (± 10%) under 800 px; user (a site's
 * /users/77/ holds listing photos too) on one under 300 px. A size that is not known keeps the image.
 * ponytail: a square shot under 800 px with "profile" in its alt goes too.
 */
export function isAvatar(i: FoundImage): boolean {
  const w = widthOf(i);
  const m = Math.max(w, i.height);
  if (!m) return false;
  const text = `${i.hint ?? ""} ${i.alt} ${pathOf(i.url)}`;
  const square = !!w && !!i.height && Math.abs(w - i.height) <= 0.1 * m && m < 800;
  return (AVATAR.test(text) && (m < 300 || square)) || (USER.test(text) && m < 300);
}
/**
 * An icon: 64 px or less, an svg / ico under 2 KB (when the page says its size), or icon, logo or sprite in its class or path on an image
 * under 300 px wide or of unknown width (a 1600 px new-logo-reveal.jpg is a picture).
 */
export function isIcon(i: FoundImage): boolean {
  const w = widthOf(i);
  const path = pathOf(i.url);
  return (Math.max(w, i.height) > 0 && Math.max(w, i.height) <= 64) || (/\.(?:svg|ico)$/i.test(path) && !!i.bytes && i.bytes < 2048) || (w < 300 && ICON.test(`${i.hint ?? ""} ${path}`));
}

/**
 * The images a run keeps of one page, in document order: largestOnly merges the variants of one image on this page (assetKey) into the
 * first one's place with the widest's url and size (no width known: the first variant), then exclude and minWidth drop images (width =
 * loaded, attribute or srcset descriptor; not known = dropped by minWidth). seen = what the run already gave (URLs, or asset keys with
 * largestOnly): a later page's variant of an image already given is left out, even a wider one — rows go out page by page. No options: as before.
 */
export function pickImages(images: FoundImage[], o: ImagesOptions = {}, seen = new Set<string>()): FoundImage[] {
  let out = images;
  if (o.largestOnly) {
    const by = new Map<string, FoundImage>();
    for (const i of images) {
      const cur = by.get(assetKey(i.url));
      if (!cur) by.set(assetKey(i.url), { ...i });
      else {
        if (widthOf(i) > widthOf(cur)) Object.assign(cur, { url: i.url, width: i.width, height: i.height, declared: i.declared, bytes: i.bytes });
        cur.alt ||= i.alt;
      }
    }
    out = [...by.values()];
  }
  const ex = new Set(o.exclude);
  const key = o.largestOnly ? assetKey : (u: string) => u;
  return out
    .filter((i) => !(ex.has("avatar") && isAvatar(i)) && !(ex.has("icon") && isIcon(i)) && !(o.minWidth && widthOf(i) < o.minWidth))
    .filter((i) => !seen.has(key(i.url)) && !!seen.add(key(i.url)))
    .map((i) => ((o.largestOnly || o.minWidth) && !i.width && i.declared ? { ...i, width: i.declared } : i));
}

/**
 * Formats a safe downloaded image filename from a multi-column template such as `{brand}-{name}-{i}`.
 * Preserves the image extension from `fallbackUrl` (defaulting to `.jpg`) and strips filesystem-unsafe characters.
 */
export function formatImageFilename(template: string, row: Row, index: number, fallbackUrl: string): string {
  const extMatch = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(fallbackUrl);
  const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : ".jpg";
  const replaced = template.replace(/\{([^}]+)\}/g, (_m, k: string) => {
    const key = k.trim();
    if (key === "i" || key === "index") return String(index + 1);
    return String(row[key] ?? "").trim();
  });
  const safe = replaced
    .replace(/[/\\?%*:|"<>]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 120);
  const base = safe || `image-${index + 1}`;
  return /\.[a-z0-9]{2,5}$/i.test(base) ? base : `${base}${ext}`;
}
