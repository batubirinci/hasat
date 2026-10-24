import { describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, type Row } from "@hasat/shared";
import { coordinates, isMapsUrl, mapsFeed, mapsId, mapsPlace } from "../src/core/maps";
import { runDetails } from "../src/sw/details";
import { NO_FEED, runMaps } from "../src/sw/maps";

// robots.txt is its own test (robotsfetch.test.ts): here every page is allowed, without a network fetch
vi.mock("../src/sw/robots", () => ({
  assertRobots: async () => {},
  robotsCheck: async () => ({ allowed: true }),
  respectsRobots: async (j?: boolean) => j ?? true,
  politeOptions: async (o: unknown) => o,
}));

vi.mock("../src/core/pool", async (orig) => ({ ...(await orig<typeof import("../src/core/pool")>()), sleep: async () => {} }));

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");

describe("Google Maps", () => {
  it("coordinates: the place pin first, else the map centre", () => {
    expect(coordinates("https://www.google.com/maps/place/Cafe/@52.5,13.4,17z/data=!3d52.5200066!4d13.404954")).toEqual({ lat: "52.5200066", lng: "13.404954" });
    expect(coordinates("https://www.google.com/maps/search/cafe/@-33.86,151.2,14z")).toEqual({ lat: "-33.86", lng: "151.2" });
    expect(coordinates("https://www.google.com/maps")).toEqual({ lat: "", lng: "" });
  });

  it("mapsId: the same place in the feed's link and on its page", () => {
    const id = "0x13541519b4e6cbc1:0xfc9ca1f4b30574e8";
    expect(mapsId(`https://www.google.com/maps/place/Le+Petit+Chef/data=!4m7!3m6!1s${id}!8m2!3d41.99!4d21.43!19sChIJwcvm`)).toBe(id);
    expect(mapsId(`https://www.google.com/maps/place/Le+Petit+Chef/@41.99,21.43,17z/data=!3m1!4b1!4m6!3m5!1s${id}!8m2`)).toBe(id);
    expect(mapsId("https://www.google.com/maps/search/cafes/")).toBe("");
  });

  it("isMapsUrl: https google.<tld> (or www.) /maps only", () => {
    for (const u of ["https://www.google.com/maps/search/cafe", "https://google.de/maps/place/X", "https://www.google.co.uk/maps", "https://www.google.com.tr/maps/@1,2,3z"]) expect(isMapsUrl(u), u).toBe(true);
    for (const u of ["https://www.google.com.evil.io/maps/", "https://google.evil.io/maps/", "https://evilgoogle.com/maps/", "http://www.google.com/maps/", "https://www.google.com/mapsx", "https://www.google.com/search?q=/maps/", "chrome://google.com/maps/", "not a url", ""]) expect(isMapsUrl(u), u).toBe(false);
  });

  it("the feed: place links (once each), scrolled; end when Maps says so", () => {
    document.body.innerHTML = `<div role="feed"><a href="/maps/place/A/data=!3d1!4d2">A</a><a href="/maps/place/A/data=!3d1!4d2">A</a><a href="/maps/place/B">B</a></div>`;
    expect(mapsFeed(document)).toEqual({ links: ["https://shop.test/maps/place/A/data=!3d1!4d2", "https://shop.test/maps/place/B"], end: false, feed: true });
    document.querySelector('[role="feed"]')!.insertAdjacentHTML("beforeend", `<span class="HlvSq">You've reached the end of the list.</span>`);
    expect(mapsFeed(document).end).toBe(true);
    document.body.innerHTML = `<h1>A place</h1><a href="/maps/place/C">C</a>`;
    expect(mapsFeed(document)).toMatchObject({ end: true, feed: false });
  });

  it("a place page", () => {
    const doc = parse(`<body><h1 class="DUwDvf">Café Blau</h1>
      <div class="F7nice"><span><span aria-hidden="true">4,6</span></span><span><span>(1,234)</span></span></div>
      <button class="DkEaL">Coffee shop</button>
      <button data-item-id="address" aria-label="Address: Torstraße 1, 10119 Berlin">Torstraße 1</button>
      <a data-item-id="authority" href="https://blau.test/">blau.test</a>
      <button data-item-id="phone:tel:+493012345">030 12345</button>
      <div class="t39EBf" aria-label="Monday, 8 AM to 6 PM; Tuesday, 8 AM to 6 PM"></div>
      <button jsaction="pane.heroHeaderImage.click"><img src="https://lh5.googleusercontent.com/p/abc=w400"></button></body>`);
    expect(mapsPlace(doc, "https://www.google.com/maps/place/Cafe+Blau/data=!3d52.53!4d13.4")).toEqual({
      name: "Café Blau",
      rating: 4.6,
      review_count: 1234,
      category: "Coffee shop",
      address: "Torstraße 1, 10119 Berlin",
      latitude: "52.53",
      longitude: "13.4",
      phone: "+493012345",
      website: "https://blau.test/",
      hours: "Monday, 8 AM to 6 PM; Tuesday, 8 AM to 6 PM",
      images: "https://lh5.googleusercontent.com/p/abc=w400",
      place_url: "https://www.google.com/maps/place/Cafe+Blau/data=!3d52.53!4d13.4",
      maps_id: "",
    });
    expect(mapsPlace(parse("<body><h1>New</h1></body>"), "u")).toMatchObject({ rating: "", review_count: "" });
  });

  it("hours table: cells of a row are separated, rows joined by semicolons", () => {
    const doc = parse(`<body><table class="eK4R0e"><tr><td>Pazartesi</td><td>08:00–19:00</td></tr><tr><th>Cumartesi</th><td>Kapalı</td></tr></table></body>`);
    expect(mapsPlace(doc, "https://www.google.com/maps/place/X").hours).toBe("Pazartesi 08:00–19:00; Cumartesi Kapalı");
  });
});

const G = "https://www.google.com";
const search = `${G}/maps/search/cafes/@52.5,13.4,14z`;
const place = (i: number) => `${G}/maps/place/Cafe+${i}/data=!3d52.5!4d13.4`;
type Feed = { links: string[]; end: boolean; feed?: boolean };
let feed: (n: number) => Feed = () => ({ links: [], end: true });
let scrolls = 0;
let nextId = 100;
let feedTab = 0; // a background run's first tab
const tabUrl = new Map<number, string>();
const opened: string[] = [];
const removed: number[] = [];
vi.stubGlobal("chrome", {
  tabs: {
    create: async (p: { url: string }) => (tabUrl.set(nextId, p.url), opened.push(p.url), { id: nextId++ }),
    get: async (id: number) => ({ status: "complete", url: tabUrl.get(id) }),
    update: async (id: number, p: { url: string }) => void (tabUrl.set(id, p.url), opened.push(p.url)),
    remove: async (id: number) => void removed.push(id),
    sendMessage: async (id: number, m: { cmd: string }) => {
      if (m.cmd !== "mapsFeed") return { row: { name: tabUrl.get(id) } };
      if (scrolls > 1000) throw new Error("the feed was scrolled forever");
      return { feed: true, ...feed(scrolls++) };
    },
  },
  scripting: { executeScript: async () => [] },
  storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async () => ({}) } }, // no unblocker settings: the defaults
});

async function maps(url: string, o: { max?: number; tabId?: number; signal?: AbortSignal } = {}): Promise<string[]> {
  const rows: Row[] = [];
  scrolls = 0;
  opened.length = 0;
  removed.length = 0;
  feedTab = nextId;
  await runMaps({ mode: "maps", url, options: { ...DEFAULT_OPTIONS, delayMs: 0, maxItems: o.max } }, { rows: async (r) => void rows.push(...r), progress: () => {} }, o.signal ?? new AbortController().signal, o.tabId);
  return rows.map((r) => String(r._url));
}

describe("runMaps", () => {
  it("opens only this origin's place pages: not other sites, logout links, chrome: or javascript: URLs", async () => {
    feed = () => ({
      links: [place(1), "https://evil.test/maps/place/x", `${G}/accounts/Logout?continue=/maps/place/`, `${G}/maps/place/x/logout`, "chrome://settings/?/maps/place/", "javascript:alert(1)//maps/place/"],
      end: true,
    });
    expect(await maps(search)).toEqual([place(1)]);
    expect(opened).toEqual([search, place(1)]);
  });

  it("runDetails refuses a non-http(s) URL as an _error row, never opening it", async () => {
    const rows: Row[] = [];
    opened.length = 0;
    const job = { kind: "details" as const, title: "", url: "", urls: ["chrome://settings/", "javascript:alert(1)", place(1)], steps: [], options: { ...DEFAULT_OPTIONS, delayMs: 0, concurrency: 1 }, clean: false };
    await runDetails(job, { rows: async (r) => void rows.push(...r), progress: () => {} }, new AbortController().signal);
    expect(rows.map((r) => [r._url, !!r._error])).toEqual([["chrome://settings/", true], ["javascript:alert(1)", true], [place(1), false]]);
    expect(rows[0]._error).toMatch(/only http/);
    expect(opened).toEqual([place(1)]);
  });

  it("stops after three scrolls that add nothing, without Maps' end marker; closes its background tab", async () => {
    feed = () => ({ links: [place(1), place(2)], end: false });
    expect(await maps(search)).toEqual([place(1), place(2)]);
    expect(scrolls).toBe(4);
    expect(removed).toContain(feedTab);
  });

  it("stops at maxItems", async () => {
    feed = (n) => ({ links: [place(2 * n), place(2 * n + 1)], end: false });
    expect(await maps(search, { max: 3 })).toEqual([place(0), place(1), place(2)]);
    expect(scrolls).toBe(2);
  });

  it("caps an endless feed: 500 places without maxItems, 200 scrolls", async () => {
    feed = (n) => ({ links: Array.from({ length: 10 }, (_, k) => place(10 * n + k)), end: false });
    expect(await maps(search)).toHaveLength(500);
    feed = (n) => ({ links: [place(n)], end: false });
    expect(await maps(search)).toHaveLength(200);
    expect(scrolls).toBe(200);
  });

  it("cancel stops scrolling and opens no place", async () => {
    const ac = new AbortController();
    feed = (n) => (n === 1 && ac.abort(), { links: [place(n)], end: false });
    expect(await maps(search, { signal: ac.signal })).toEqual([]);
    expect(opened).toEqual([search]);
    expect(removed).toEqual([feedTab]);
  });

  it("in the user's tab: scrolls it, never closes it", async () => {
    tabUrl.set(5, search);
    feed = () => ({ links: [place(1)], end: true });
    expect(await maps(search, { tabId: 5 })).toEqual([place(1)]);
    expect(opened).toEqual([place(1)]);
    expect(removed).not.toContain(5);
  });

  it("a search with no results list fails saying which URL works, after waiting for the feed to render; closes its tab", async () => {
    feed = () => ({ links: [], end: true, feed: false });
    await expect(maps(`${G}/maps/search/Skopje/`)).rejects.toThrow(NO_FEED);
    expect(scrolls).toBe(5);
    expect(opened).toEqual([`${G}/maps/search/Skopje/`]);
    expect(removed).toEqual([feedTab]);
    feed = (n) => (n < 2 ? { links: [], end: true, feed: false } : { links: [place(1)], end: true });
    expect(await maps(search)).toEqual([place(1)]);
  });

  it("a place URL: extracted alone, unless the user's tab shows a results feed beside it", async () => {
    expect(await maps(place(9))).toEqual([place(9)]);
    expect(scrolls).toBe(0);
    tabUrl.set(5, place(9));
    feed = () => ({ links: [place(3)], end: true, feed: false });
    expect(await maps(place(9), { tabId: 5 })).toEqual([place(9)]);
    feed = () => ({ links: [place(1), place(2)], end: true });
    expect(await maps(place(9), { tabId: 5 })).toEqual([place(1), place(2)]);
  });
});
