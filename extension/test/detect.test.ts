import { describe, expect, it, vi } from "vitest";
import { load } from "./load";
import { detectLists } from "../src/core/autodetect";
import { findList, levelAt } from "../src/core/detect";
import { nthCss } from "../src/core/selectors";
import { extractList } from "../src/core/extract";

describe("findList", () => {
  it("finds the product cards from a click on a price", () => {
    const doc = load("cards.html");
    const l = findList(doc.querySelectorAll("h4.price")[1])!;
    expect(l.container).toBe(doc.querySelector("div.row"));
    expect(l.item).toBe("div.col-md-4.product-wrapper");
    expect(l.items).toHaveLength(4);
  });

  it("skips repeating decorations (stars) and still finds the cards", () => {
    const l = findList(load("cards.html").querySelector("span.star")!)!;
    expect(l.item).toBe("div.col-md-4.product-wrapper");
  });

  it("falls back to plain repeating elements when nothing richer exists", () => {
    document.body.innerHTML = "<ul><li>Alpha</li><li>Beta</li><li>Gamma</li></ul>";
    const l = findList(document.querySelector("li")!)!;
    expect(l.items.map((e) => e.textContent)).toEqual(["Alpha", "Beta", "Gamma"]);
  });

  it("matches items whose extra classes vary (woocommerce first/last/instock)", () => {
    const doc = load("woo.html");
    const l = findList(doc.querySelectorAll("span.price")[2])!;
    expect(l.container).toBe(doc.querySelector("ul.products"));
    expect(l.items).toHaveLength(8);
    expect(l.item).toBe("li.product.type-product");
  });

  it("ignores hashed class names when matching items", () => {
    const hashes = ["kTFhJh", "xYzAbC", "Card_item__3x9Kq", "Qwerty", "aBcDeF"];
    document.body.innerHTML = "<div>" + hashes.map((h, i) => `<div class="product ${h}"><b>T${i}</b><i>$${i}</i></div>`).join("") + "</div>";
    const l = findList(document.querySelector("b")!)!;
    expect(l.item).toBe("div.product");
    expect(l.items).toHaveLength(5);
  });

  it("never picks a table cell level: rich cells still resolve to rows", () => {
    const row = (i: number) => `<tr>${[1, 2, 3].map((c) => `<td><a href="/${i}/${c}"><span>x${c}</span></a></td>`).join("")}</tr>`;
    document.body.innerHTML = "<table><tbody>" + [1, 2, 3, 4, 5].map(row).join("") + "</tbody></table>";
    const l = findList(document.querySelector("td span")!)!;
    expect(l.item).toBe("tr");
    expect(l.items).toHaveLength(5);
  });

  it("returns null when nothing repeats", () => {
    document.body.innerHTML = "<div><p>only</p></div>";
    expect(findList(document.querySelector("p")!)).toBeNull();
  });
});

describe("detectLists on prefixed XML (RSS)", () => {
  const item = (k: number) =>
    `<item><title>Story ${k}</title><description>A summary of story ${k}</description><link>https://news.test/${k}</link><pubDate>Mon, 2${k} Oct 2026 10:00:00 GMT</pubDate><media:thumbnail width="240" height="135" url="https://news.test/${k}.jpg"/></item>`;
  const rss = `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>World</title>${[1, 2, 3, 4, 5].map(item).join("")}</channel></rss>`;

  it("lists the items of an XML document (no body, camel-case tags, a media: prefix)", () => {
    const doc = new DOMParser().parseFromString(rss, "application/xml");
    const [best] = detectLists(doc);
    expect(best).toMatchObject({ count: 5, list: { item: "item" } });
    expect(best.sample[0]).toMatchObject({ title: "Story 1", link: "https://news.test/1", pub_date: "Mon, 21 Oct 2026 10:00:00 GMT" });
    expect(extractList(doc, best.list)).toHaveLength(5);
  });

  it("lists items whose tag keeps the colon (an HTML parse of the feed)", () => {
    document.body.innerHTML = `<div id="src">${[1, 2, 3, 4].map(item).join("")}</div>`;
    const [best] = detectLists(document);
    expect(best).toMatchObject({ count: 4, list: { item: "item" } });
    expect(extractList(document, best.list)).toHaveLength(4);
  });

  it("a colon tag as the item itself is escaped, not an error", () => {
    document.body.innerHTML = `<div>${[1, 2, 3].map((k) => `<media:content url="/${k}.jpg"><b>Photo ${k}</b><i>Credit ${k}</i></media:content>`).join("")}</div>`;
    expect(detectLists(document)[0]).toMatchObject({ count: 3, list: { item: "media\\:content" } });
  });

  it("skips a candidate whose selector fails instead of failing the whole detect", () => {
    const cards = (cls: string) => Array.from({ length: 4 }, (_, k) => `<div class="${cls}"><a href="/${k}">Item ${k}</a><b>x</b></div>`).join("");
    document.body.innerHTML = `<main><section>${cards("bad")}</section><section>${cards("card")}</section></main>`;
    const matches = Element.prototype.matches;
    const spy = vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, sel: string) {
      if (sel === "div.bad") throw new SyntaxError(`'${sel}' is not a valid selector`);
      return matches.call(this, sel);
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(detectLists(document).map((l) => l.list.item)).toEqual(["div.card"]);
      expect(warn).toHaveBeenCalledTimes(1); // one line per detect call, however many candidates were skipped
    } finally {
      spy.mockRestore();
      warn.mockRestore();
    }
  });

  it("rethrows anything that is not a SyntaxError (a real bug is not a skipped candidate)", () => {
    document.body.innerHTML = `<main>${Array.from({ length: 4 }, (_, k) => `<div class="card"><a href="/${k}">Item ${k}</a><b>x</b></div>`).join("")}</main>`;
    const matches = Element.prototype.matches;
    const spy = vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, sel: string) {
      if (sel === "div.card") throw new TypeError("boom");
      return matches.call(this, sel);
    });
    try {
      expect(() => detectLists(document)).toThrow(TypeError);
    } finally {
      spy.mockRestore();
    }
  });
});

// jsdom's selector engine disagrees with Blink on a prefixed element ("title" never matches <media:title> in jsdom, always does in
// Blink), so these tests assert the selectors emitted and the real <title>'s values, never what a media column reads. Against real
// Blink (about:blank, DOMParser application/xml) both orders gave title = T, media_title = M and no repeated selector.
describe("detectLists on a feed with a prefixed element beside one of the same local name (MRSS)", () => {
  const item = (k: number, order: "media-first" | "title-first") => {
    const media = `<media:title>M${k}</media:title><media:description>Media text ${k}</media:description>`;
    const own = `<title>T${k}</title><description>Own text ${k}</description>`;
    return `<item>${order === "media-first" ? media + own : own + media}<link>https://news.test/${k}</link></item>`;
  };
  const feed = (order: "media-first" | "title-first") =>
    new DOMParser().parseFromString(
      `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>World</title>${[1, 2, 3].map((k) => item(k, order)).join("")}</channel></rss>`,
      "application/xml",
    );

  it.each(["title-first", "media-first"] as const)("%s: title is the real <title>, no column or selector repeats", (order) => {
    const doc = feed(order);
    const [best] = detectLists(doc);
    const names = best.list.fields.map((f) => f.name);
    const selectors = best.list.fields.map((f) => f.selector?.candidates[0].value);
    expect(names).toEqual(expect.arrayContaining(["title", "description", "media_title", "media_description", "link"]));
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(selectors).size).toBe(selectors.length);
    expect(extractList(doc, best.list).map((r) => [r.title, r.description])).toEqual([1, 2, 3].map((k) => [`T${k}`, `Own text ${k}`]));
  });

  it("a clashing element is addressed by its position among all siblings, a lone one by its type", () => {
    const first = feed("media-first").querySelector("item")!;
    expect(nthCss(first.children[0], first)).toBe(":scope > title:nth-child(1)");
    expect(nthCss(first.children[1], first)).toBe(":scope > description:nth-child(2)");
    expect(nthCss(first.children[2], first)).toBe(":scope > title:nth-child(3)");
    expect(nthCss(first.children[4], first)).toBe(":scope > link:nth-of-type(1)");
  });

  it("the item signature counts same-local-name siblings, as the type selector it emits does", () => {
    const doc = new DOMParser().parseFromString(
      `<r xmlns:m="urn:m"><m:i class="a">1</m:i><i class="a b">2</i><i class="a b">3</i></r>`,
      "application/xml",
    );
    expect(levelAt(doc.querySelectorAll("i")[0])!.item).toBe("i.a");
  });
});
