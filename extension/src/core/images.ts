import type { Row } from "@scraper61/shared";
import { abs, norm } from "./dom";

export type FoundImage = { url: string; width: number; height: number; alt: string; source: "img" | "background" | "meta" };

/**
 * The largest candidate of a srcset (by its w or x descriptor; the first when there are none). Parsed like the HTML spec:
 * a URL is a run of non-spaces (commas inside it, as in CDN URLs, are kept; trailing ones end it), its descriptors go to
 * the next comma.
 */
export function largestSrc(srcset: string | null): string {
  let best = "";
  let size = -1;
  for (const [, url, d = ""] of (srcset ?? "").matchAll(/([^\s,]\S*?)(?:,+(?=\s|$)|(?=\s|$)([^,]*))/g)) {
    const n = parseFloat(d) || 0;
    if (n > size) [best, size] = [url, n];
  }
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
  const add = (raw: string | null | undefined, source: FoundImage["source"], alt = "", width = 0, height = 0) => {
    const v = raw?.trim();
    if (!v || v.startsWith("data:")) return;
    const url = abs(doc, v);
    if (!/^https?:\/\//i.test(url)) return;
    const cur = found.get(url);
    if (!cur) found.set(url, { url, width, height, alt, source });
    else if (!cur.width && width) Object.assign(cur, { width, height });
  };
  for (const img of doc.querySelectorAll("img")) {
    const alt = norm(img.getAttribute("alt"));
    const w = Number(img.getAttribute("width")) || 0;
    const h = Number(img.getAttribute("height")) || 0;
    for (const a of ["data-src", "data-lazy-src", "data-original"]) add(img.getAttribute(a), "img", alt, w, h);
    add(largestSrc(img.getAttribute("data-srcset")), "img", alt);
    add(largestSrc(img.getAttribute("srcset")), "img", alt);
    add(img.currentSrc || img.getAttribute("src"), "img", alt, img.naturalWidth || w, img.naturalHeight || h);
  }
  for (const s of doc.querySelectorAll("picture source[srcset]")) add(largestSrc(s.getAttribute("srcset")), "img");
  for (const el of [...doc.querySelectorAll("body *")].slice(0, 5000)) {
    const bg = (el as HTMLElement).style?.backgroundImage || doc.defaultView?.getComputedStyle(el).backgroundImage || "";
    for (const m of bg.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) add(m[1], "background");
  }
  for (const m of doc.querySelectorAll('meta[property="og:image"], meta[name="og:image"], meta[name="twitter:image"], meta[property="twitter:image"]')) add(m.getAttribute("content"), "meta");
  const all = [...found.values()];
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
