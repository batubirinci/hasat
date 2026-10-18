import { describe, expect, it } from "vitest";
import { load } from "./load";
import { detectLists, findNextButton } from "../src/core/autodetect";
import { resolve } from "../src/core/selectors";

describe("detectLists", () => {
  it("ranks the product cards first and skips nav/pagination", () => {
    const lists = detectLists(load("cards.html"));
    expect(lists[0]).toMatchObject({ count: 4, list: { item: "div.col-md-4.product-wrapper" } });
    expect(lists[0].list.fields.map((f) => f.name)).toEqual(expect.arrayContaining(["price", "title", "title_url"]));
    expect(lists[0].sample[0].title).toBe("Asus VivoBook");
    expect(lists.every((l) => !l.list.item.startsWith("li"))).toBe(true);
  });

  it("finds items whose extra classes vary (woo)", () => {
    expect(detectLists(load("woo.html"))[0].count).toBe(8);
  });

  it("returns [] when nothing repeats", () => {
    document.body.innerHTML = "<main><p>one</p></main>";
    expect(detectLists(document)).toEqual([]);
  });
});

describe("findNextButton", () => {
  it("finds rel=next and reports that it navigates", () => {
    const doc = load("cards.html");
    const n = findNextButton(doc)!;
    expect(n.navigates).toBe(true);
    expect(resolve(doc, n.selector, { strict: true })?.getAttribute("rel")).toBe("next");
  });

  it("finds a load-more button that stays on the page", () => {
    document.body.innerHTML = '<div><a href="/a">A</a></div><button class="x">Load more</button>';
    const n = findNextButton(document)!;
    expect(n.navigates).toBe(false);
    expect(n.selector.text).toBe("Load more");
  });

  it("ignores disabled next links and returns null without one", () => {
    document.body.innerHTML = '<a rel="next" class="disabled" href="?p=3">›</a><a href="/x">x</a>';
    expect(findNextButton(document)).toBeNull();
  });
});
