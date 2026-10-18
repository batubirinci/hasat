import { describe, expect, it } from "vitest";
import { load } from "./load";
import { queryAll, relSelector, resolve, selectorSetFor, semanticCss, signature, stableClasses } from "../src/core/selectors";

describe("selectors", () => {
  it("keeps only stable classes, sorted", () => {
    const el = document.createElement("div");
    el.className = "price css-1x2y3z sc-abc _hidden Ab12CD34 col-md-4 product-123";
    expect(stableClasses(el)).toEqual(["col-md-4", "price"]);
    expect(signature(el)).toBe("div.col-md-4.price");
  });

  it("rejects styled-components and CSS-module hashes but keeps BEM names", () => {
    const el = document.createElement("div");
    el.className = "kTFhJh Card_title__3x9Kq card__title product";
    expect(stableClasses(el)).toEqual(["card__title", "product"]);
  });

  it("keeps ordinary 5-8 letter names with one capital", () => {
    const el = document.createElement("div");
    el.className = "Price Product isActive btnLink kTFhJh kGqVpZ";
    expect(stableClasses(el)).toEqual(["Price", "Product", "btnLink", "isActive"]);
  });

  it("does not use ids in selectors relative to an item", () => {
    document.body.innerHTML = '<div class="card"><h3 id="title-1">A</h3></div>';
    const item = document.querySelector(".card")!;
    expect(semanticCss(item.querySelector("h3")!, item)).toBe("h3");
    expect(semanticCss(item.querySelector("h3")!, document)).toBe("#title-1");
  });

  it("matches button text containing non-breaking spaces", () => {
    document.body.innerHTML = "<a href='?p=2'>Next\u00a0›</a>";
    const set = selectorSetFor(document.querySelector("a")!, { button: true });
    expect(set.candidates[0].value).toBe("//a[normalize-space(translate(string(),'\u00a0',' '))=\"Next ›\"]");
    expect(queryAll(document, set.candidates[0])).toHaveLength(1);
  });

  it("escapes newlines in aria-label selectors", () => {
    document.body.innerHTML = '<button aria-label="Next\npage">go</button>';
    const set = selectorSetFor(document.querySelector("button")!, { button: true });
    const css = set.candidates.find((c) => c.value.includes("aria-label"))!;
    expect(css.value).toBe('button[aria-label="Next\\A page"]');
    expect(queryAll(document, css)).toHaveLength(1);
  });

  it("builds container candidates: semantic css, xpath, nth-of-type", () => {
    const doc = load("cards.html");
    const row = doc.querySelector("div.row")!;
    const set = selectorSetFor(row);
    expect(set.candidates).toEqual([
      { type: "css", value: "div.row" },
      { type: "xpath", value: "/html/body/div/div" },
      { type: "css", value: "body:nth-of-type(1) > div:nth-of-type(1) > div:nth-of-type(1)" },
    ]);
    expect(set.byteSize).toBe(row.outerHTML.length);
    expect(set.text).toBeUndefined();
    for (const c of set.candidates) expect(queryAll(doc, c)[0]).toBe(row);
  });

  it("puts button candidates first and records the text", () => {
    const doc = load("cards.html");
    const set = selectorSetFor(doc.querySelector('a[rel="next"]')!, { button: true });
    expect(set.candidates.slice(0, 3)).toEqual([
      { type: "xpath", value: '//a[normalize-space(translate(string(),\'\u00a0\',\' \'))="›"]' },
      { type: "css", value: 'a[aria-label="Next »"]' },
      { type: "css", value: 'a[rel="next"]' },
    ]);
    expect(set.text).toBe("›");
  });

  it("relSelector falls back to :scope nth-of-type when nothing semantic is unique", () => {
    const doc = load("cards.html");
    const item = doc.querySelector(".product-wrapper")!;
    const rating = item.querySelector("[data-rating]")!;
    expect(semanticCss(rating, item)).toBeNull();
    const sel = relSelector(rating, item);
    expect(sel).toBe(":scope > div:nth-of-type(1) > div:nth-of-type(2) > p:nth-of-type(2)");
    expect(item.querySelector(sel)).toBe(rating);
    expect(relSelector(item.querySelector("h4.price")!, item)).toBe("h4.price");
  });

  it("resolve falls back to the next candidate when the first one breaks", () => {
    const doc = load("cards.html");
    const row = doc.querySelector("div.row")!;
    const set = selectorSetFor(row);
    set.candidates[0] = { type: "css", value: "div.renamed-class" };
    expect(resolve(doc, set)).toBe(row);
  });

  it("strict resolve refuses a different button; lenient would click it", () => {
    const doc = load("cards.html");
    const set = selectorSetFor(doc.querySelector('a[rel="next"]')!, { button: true });
    const last = new DOMParser().parseFromString(
      '<body><nav></nav><div class="col-lg-9"><div class="row"></div><ul class="pagination"><li><a href="?page=1">1</a></li><li><a href="?page=2">2</a></li><li><a href="?page=3">3</a></li></ul></div></body>',
      "text/html",
    );
    expect(resolve(last, set, { strict: true })).toBeNull();
    expect(resolve(last, set)?.textContent).toBe("3");
  });
});
