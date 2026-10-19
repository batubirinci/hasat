import { describe, expect, it } from "vitest";
import { load } from "./load";
import { extractRow } from "../src/core/extract";
import { autoFields, fieldsForElement, nameFor, snake, unique } from "../src/core/fields";

describe("autoFields", () => {
  it("derives semantic, typed fields from the cards", () => {
    const doc = load("cards.html");
    const fields = autoFields([...doc.querySelectorAll(".product-wrapper")]);
    expect(fields.map((f) => [f.name, f.attr, f.type])).toEqual([
      ["image", "src", "image"],
      ["price", "text", "price"],
      ["title", "text", "text"],
      ["title_url", "href", "link"],
      ["description", "text", "text"],
      ["review_count", "text", "text"],
      ["review_count_2", "text", "number"],
      ["rating", "data-rating", "number"],
    ]);
  });
});

describe("autoFields with per-item ids", () => {
  it("yields one field per element even when every item has a different id", () => {
    const card = (i: number) => `<div class="card"><h3 id="title-${i}">Name ${i}</h3><span class="price">$${i}</span></div>`;
    document.body.innerHTML = "<div class='list'>" + [1, 2, 3, 4].map(card).join("") + "</div>";
    const fields = autoFields([...document.querySelectorAll(".card")]);
    expect(fields.map((f) => f.selector?.candidates[0].value)).toEqual(["h3", "span.price"]);
    const rows = [...document.querySelectorAll(".card")].map((c) => extractRow(c, fields));
    expect(rows.map((r) => r.h3)).toEqual(["Name 1", "Name 2", "Name 3", "Name 4"]);
  });
});

describe("naming", () => {
  it("prefers itemprop, then class tokens, then data attrs, then type", () => {
    document.body.innerHTML = '<span itemprop="reviewCount">1</span><b class="card-title">x</b><i>3</i><img src="/a.png">';
    const [span, b, i, img] = [...document.body.children];
    expect(nameFor(span, "text", "number")).toBe("review_count");
    expect(nameFor(b, "text", "text")).toBe("title");
    expect(nameFor(b, "href", "link")).toBe("title_url");
    expect(nameFor(i, "text", "number")).toBe("number");
    expect(nameFor(i, "data-product-id", "text")).toBe("product_id");
    expect(nameFor(img, "src", "image")).toBe("image");
    expect(snake("reviewCount")).toBe("review_count");
  });

  it("ignores itemprop on an itemscope element (it names a nested object, not a value)", () => {
    document.body.innerHTML = '<h4 class="price" itemprop="offers" itemscope><span itemprop="price">$1</span></h4>';
    expect(nameFor(document.querySelector("h4")!, "text", "price")).toBe("price");
  });

  it("never names a column after a hashed class", () => {
    document.body.innerHTML = '<span class="Card_title__3x9Kq">x</span>';
    expect(nameFor(document.querySelector("span")!, "text", "text")).toBe("span");
  });

  it("unique() suffixes duplicates", () => {
    const used = new Set<string>();
    expect([unique("price", used), unique("price", used), unique("price", used)]).toEqual(["price", "price_2", "price_3"]);
  });

  it("fieldsForElement leaves leaf selectors without byteSize so detail pages with other text lengths still resolve", () => {
    const P = (h: string) => new DOMParser().parseFromString(h, "text/html");
    const p1 = P('<body><div><span class="price">$1</span><span class="sku">AB</span></div></body>');
    const fields = fieldsForElement(p1.querySelector(".price")!);
    expect(fields[0].selector?.byteSize).toBeUndefined();
    const p2 = P('<body><div><span class="sku">AB</span><span class="price">$1,299.00 incl. VAT</span></div></body>');
    expect(extractRow(p2, fields)).toEqual({ price: "$1,299.00 incl. VAT" });
  });

  it("fieldsForElement returns text + url for a link", () => {
    load("cards.html");
    const fields = fieldsForElement(document.querySelector("a.title")!);
    expect(fields.map((f) => [f.name, f.attr, f.type])).toEqual([["title", "text", "text"], ["title_url", "href", "link"]]);
    expect(fields[0].selector?.candidates[0]).toEqual({ type: "css", value: "a.title" });
  });
});
