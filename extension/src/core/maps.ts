import type { Row } from "@hasat/shared";
import { norm } from "./dom";

/**
 * Google Maps DOM, isolated here because it changes often. Data attributes (data-item-id) are language-independent; the
 * class names are Google's generated ones.
 * ponytail: verified against the Maps DOM of 2025 only, and CI tests a static look-alike (daemon/e2e/fixtures.ts), never
 * live Google Maps — when Maps changes, update these selectors (and the fixture) together.
 */
export const MAPS = {
  feed: 'div[role="feed"]',
  placeLink: 'a[href*="/maps/place/"]',
  feedEnd: "span.HlvSq", // "You've reached the end of the list."
  name: "h1.DUwDvf, h1",
  rating: 'div.F7nice span[aria-hidden="true"]',
  reviews: "div.F7nice span", // the one whose text is "(1,234)"
  category: "button.DkEaL",
  address: 'button[data-item-id="address"]',
  website: 'a[data-item-id="authority"]',
  phone: 'button[data-item-id^="phone:tel:"]',
  hours: "div.t39EBf[aria-label], table.eK4R0e",
  images: 'button[jsaction*="heroHeaderImage"] img, img[src*="googleusercontent.com"]',
};

/** A Google Maps page: https, google.<tld> or www.google.<tld> (google.com, .de, .co.uk, .com.tr…), path /maps…. */
export function isMapsUrl(href: string): boolean {
  try {
    const u = new URL(href);
    return u.protocol === "https:" && /^(www\.)?google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(u.hostname) && /^\/maps(\/|$)/.test(u.pathname);
  } catch {
    return false;
  }
}

/** Coordinates from a place URL: the place's own !3d…!4d… pin, else the map's @lat,lng centre. */
export function coordinates(href: string): { lat: string; lng: string } {
  const m = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(href) ?? /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(href);
  return { lat: m?.[1] ?? "", lng: m?.[2] ?? "" };
}

/** The search results feed: its place links so far, then it is scrolled to load more; end = Maps says the list is complete; feed = there is one. */
export function mapsFeed(doc: Document): { links: string[]; end: boolean; feed: boolean } {
  const feed = doc.querySelector(MAPS.feed);
  const links = [...new Set([...(feed ?? doc).querySelectorAll(MAPS.placeLink)].map((a) => (a as HTMLAnchorElement).href))];
  const end = !feed || !!doc.querySelector(MAPS.feedEnd); // before scrolling: what the scroll loads is read next time
  if (feed) {
    feed.scrollTop = feed.scrollHeight;
    feed.dispatchEvent(new Event("scroll")); // background tabs do not fire it themselves
  }
  return { links, end, feed: !!feed };
}

const text = (doc: Document, sel: string) => norm(doc.querySelector(sel)?.textContent);
/** "4,6" or "4.6" → 4.6 and "1234" → 1234, so a run sorts and Excel sums them; "" when the page shows none. */
const num = (t: string) => (t && Number.isFinite(Number(t.replace(",", "."))) ? Number(t.replace(",", ".")) : "");
/** Maps' own key of a place (0x…:0x…), in the feed's link and the place page's URL alike: the same place found by two searches. */
export const mapsId = (href: string) => /!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i.exec(href)?.[1] ?? "";
const label = (el: Element | null) => norm(el?.getAttribute("aria-label")?.replace(/^[^:]{1,20}:\s*/, "") || el?.textContent); // "Address: …" → "…"

/** A place page (action google_maps): name, rating and review_count (numbers), category, address, coordinates, phone, website, hours, image URLs, maps_id. */
export function mapsPlace(doc: Document, href = doc.location?.href ?? ""): Row {
  const phone = doc.querySelector(MAPS.phone)?.getAttribute("data-item-id")?.slice("phone:tel:".length) ?? "";
  const hours = doc.querySelector(MAPS.hours);
  const { lat, lng } = coordinates(href);
  return {
    name: text(doc, MAPS.name),
    rating: num(text(doc, MAPS.rating)),
    review_count: num(([...doc.querySelectorAll(MAPS.reviews)].map((s) => norm(s.textContent)).find((t) => /^\([\d.,\s]+\)$/.test(t)) ?? "").replace(/\D/g, "")),
    category: text(doc, MAPS.category),
    address: label(doc.querySelector(MAPS.address)),
    latitude: lat,
    longitude: lng,
    phone,
    website: (doc.querySelector(MAPS.website) as HTMLAnchorElement | null)?.href ?? "",
    hours: hours?.tagName === "TABLE" ? [...hours.querySelectorAll("tr")].map((r) => [...r.querySelectorAll("td, th")].map((c) => norm(c.textContent)).join(" ")).join("; ") : norm(hours?.getAttribute("aria-label")),
    images: [...new Set([...doc.querySelectorAll(MAPS.images)].map((i) => (i as HTMLImageElement).src).filter((s) => /^https?:/.test(s)))].slice(0, 5).join("; "),
    place_url: href,
    maps_id: mapsId(href),
  };
}
