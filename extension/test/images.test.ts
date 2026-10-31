import { describe, expect, it, vi } from "vitest";
import { DEFAULT_OPTIONS, imageFileName, type Row } from "@hasat/shared";
import { collectImages, imageRow, largestSrc, sizeCategory, sizeGroup } from "../src/core/images";
import { runImages } from "../src/sw/images";

// robots.txt is its own test (robotsfetch.test.ts): here every page but /private is allowed, without a network fetch
vi.mock("../src/sw/robots", () => ({
  assertRobots: async (u: string) => {
    if (u.endsWith("/private")) throw new Error("robots.txt disallows /private (Disallow: /private)");
  },
  robotsCheck: async () => ({ allowed: true }),
  respectsRobots: async (j?: boolean) => j ?? true,
  politeOptions: async (o: unknown) => o,
}));

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");

describe("collectImages", () => {
  it("img, lazy data-src, the largest srcset candidate, picture sources, CSS backgrounds and og:image — once each, http(s) only", async () => {
    const doc = parse(`<head><base href="https://shop.test/p/"><meta property="og:image" content="https://cdn.test/og.jpg"></head><body>
      <img src="a.png" width="300" height="200" alt=" A  photo ">
      <img src="data:image/gif;base64,R0lGOD" data-src="/lazy.jpg" width="100" height="100">
      <img srcset="s-1x.jpg 1x, s-2x.jpg 2x" src="s-1x.jpg">
      <picture><source srcset="/w400.webp 400w, /w800.webp 800w"><img src="a.png"></picture>
      <div style="background-image: url('/bg.jpg')"></div></body>`);
    const urls = (await collectImages(doc, 0)).map((i) => [i.url, i.source, i.width, i.height, i.alt]);
    expect(urls).toEqual([
      ["https://shop.test/p/a.png", "img", 300, 200, "A photo"],
      ["https://shop.test/lazy.jpg", "img", 100, 100, ""],
      ["https://shop.test/p/s-2x.jpg", "img", 0, 0, ""],
      ["https://shop.test/p/s-1x.jpg", "img", 0, 0, ""],
      ["https://shop.test/w800.webp", "img", 0, 0, ""],
      ["https://shop.test/bg.jpg", "background", 0, 0, ""],
      ["https://cdn.test/og.jpg", "meta", 0, 0, ""],
    ]);
  });

  it("largestSrc picks by descriptor", () => {
    expect(largestSrc("a.jpg 320w, b.jpg 1024w, c.jpg 640w")).toBe("b.jpg");
    expect(largestSrc("a.jpg")).toBe("a.jpg");
    expect(largestSrc(null)).toBe("");
    expect(largestSrc("a.jpg 320w,b.jpg 1024w")).toBe("b.jpg");
    expect(largestSrc("https://cdn.test/w_320,h_200/a.jpg 320w, https://cdn.test/w_1024,h_640/a.jpg 1024w")).toBe("https://cdn.test/w_1024,h_640/a.jpg");
    expect(largestSrc("a.jpg, b.jpg 2x")).toBe("b.jpg");
    expect(largestSrc("a.jpg,, b.jpg")).toBe("a.jpg");
  });
});

describe("groups and names", () => {
  it("groups sizes within ±15% under the group's first size; size categories", () => {
    const reps: [number, number][] = [];
    expect([sizeGroup(reps, 300, 200), sizeGroup(reps, 320, 210), sizeGroup(reps, 400, 200), sizeGroup(reps, 0, 0)]).toEqual(["300x200", "300x200", "400x200", "unknown"]);
    expect([sizeCategory(32, 32), sizeCategory(200, 100), sizeCategory(500, 300), sizeCategory(1200, 800), sizeCategory(0, 0)]).toEqual(["icon", "small", "medium", "large", "unknown"]);
    expect(imageRow({ url: "https://s.test/a.png", width: 300, height: 200, alt: "x", source: "img" }, "https://s.test/", [])).toEqual({
      url: "https://s.test/a.png", width: "300", height: "200", alt: "x", page: "https://s.test/", group: "300x200", size: "medium", source: "img",
    });
  });

  it("file names from a multi-column template: safe characters, the URL's extension", () => {
    const row = { url: "https://cdn.test/img/Red%20Shoe.PNG?v=2", page: "https://shop.test/p/1", alt: "Red shoe / side", width: "300", height: "200" };
    expect(imageFileName("{index}-{name}", row, 3)).toBe("3-Red_Shoe.png");
    expect(imageFileName("{host}_{alt}_{width}x{height}", row, 1)).toBe("shop.test_Red_shoe_side_300x200.png");
    expect(imageFileName("../{missing}", { url: "https://cdn.test/x", page: "" }, 7, "webp")).toBe("7.webp");
  });
});

describe("runImages", () => {
  // https → http redirects: the tab shows the http URL and tells its onUpdated listeners by the time it reads "complete", as Chrome does
  const redirects: Record<string, string> = { "https://shop.test/old": "http://shop.test/old/", "https://shop.test/feed": "http://shop.test/feed.json" };
  type Listener = (id: number, change: { url: string }, tab: { url: string }) => void;
  const listeners = new Set<Listener>();
  const shown = new Map<number, string>(); // one tab per lane, each on its own page
  const updates = new Map<number, string>();
  let ids = 0;
  const go = (id: number, to: string) => {
    const url = redirects[to] ?? to;
    shown.set(id, url);
    if (url !== to) updates.set(id, url);
  };
  vi.stubGlobal("chrome", {
    tabs: {
      create: async (p: { url: string }) => (go(++ids, p.url), { id: ids }),
      get: async (id: number) => {
        const u = updates.get(id);
        updates.delete(id);
        if (u) listeners.forEach((l) => l(id, { url: u }, { url: u }));
        return { status: "complete", url: shown.get(id) };
      },
      update: async (id: number, p: { url: string }) => void go(id, p.url),
      remove: async () => {},
      onUpdated: { addListener: (l: Listener) => void listeners.add(l), removeListener: (l: Listener) => void listeners.delete(l) },
      sendMessage: async (id: number, m: { cmd: string }) => {
        const url = shown.get(id)!;
        if (m.cmd === "pageInfo") return { httpStatus: 200, finalUrl: url, contentType: url.endsWith(".json") ? "application/json" : "text/html" };
        if (m.cmd !== "images") return {}; // unblock: nothing to clear
        await new Promise((r) => setTimeout(r)); // a later task, as from a real page: every lane has loaded its page before any row is made
        return { images: ["a.jpg", "b.jpg"].map((f) => ({ url: new URL(f, url).href, width: 800, height: 600, alt: "", source: "img" })) };
      },
    },
    scripting: { executeScript: async () => [] },
    storage: { session: { set: async () => {}, remove: async () => {} }, local: { get: async () => ({}) } },
  });

  it("every row of a page the browser was sent to http for carries _note insecure_redirect, its error row too; the lane's next page has none", async () => {
    const rows: Row[] = [];
    const urls = ["https://shop.test/old", "https://shop.test/new", "https://shop.test/feed"];
    await runImages({ mode: "images", urls, options: { ...DEFAULT_OPTIONS, delayMs: 0, concurrency: 1 } }, { rows: async (r) => void rows.push(...r), progress: () => {} }, new AbortController().signal);
    expect(rows.map((r) => [r.url ?? r._url, r.page ?? r._error, r._note ?? ""])).toEqual([
      ["http://shop.test/old/a.jpg", "https://shop.test/old", "insecure_redirect"],
      ["http://shop.test/old/b.jpg", "https://shop.test/old", "insecure_redirect"],
      ["https://shop.test/a.jpg", "https://shop.test/new", ""],
      ["https://shop.test/b.jpg", "https://shop.test/new", ""],
      ["https://shop.test/feed", "this URL returns JSON (application/json) — use scrape mode json", "insecure_redirect"],
    ]);
  });

  it("the note is decided per URL: a URL refused after a downgraded page in the same lane has none", async () => {
    const rows: Row[] = [];
    const urls = ["https://shop.test/old", "https://shop.test/private"];
    await runImages({ mode: "images", urls, options: { ...DEFAULT_OPTIONS, delayMs: 0, concurrency: 1 } }, { rows: async (r) => void rows.push(...r), progress: () => {} }, new AbortController().signal);
    expect(rows.map((r) => [r.url ?? r._url, r.page ?? r._error, r._note ?? ""])).toEqual([
      ["http://shop.test/old/a.jpg", "https://shop.test/old", "insecure_redirect"],
      ["http://shop.test/old/b.jpg", "https://shop.test/old", "insecure_redirect"],
      ["https://shop.test/private", "robots.txt disallows /private (Disallow: /private)", ""], // never opened: the lane's tab still shows /old's http page, with its note
    ]);
  });

  it("each lane keeps its own page's note: two lanes at once, only the downgraded page's rows carry it", async () => {
    const rows: Row[] = [];
    const urls = ["https://shop.test/old", "https://shop.test/new"];
    await runImages({ mode: "images", urls, options: { ...DEFAULT_OPTIONS, delayMs: 0, concurrency: 2 } }, { rows: async (r) => void rows.push(...r), progress: () => {} }, new AbortController().signal);
    expect(rows.map((r) => [r.url, r.page, r._note ?? ""]).sort()).toEqual([
      ["http://shop.test/old/a.jpg", "https://shop.test/old", "insecure_redirect"],
      ["http://shop.test/old/b.jpg", "https://shop.test/old", "insecure_redirect"],
      ["https://shop.test/a.jpg", "https://shop.test/new", ""],
      ["https://shop.test/b.jpg", "https://shop.test/new", ""],
    ]);
  });
});
