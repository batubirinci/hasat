import { describe, expect, it } from "vitest";
import { load } from "./load";
import { findList } from "../src/core/detect";
import { extractList, type ConcreteList } from "../src/core/extract";
import { autoFields } from "../src/core/fields";
import { selectorSetFor } from "../src/core/selectors";

function pickCards(): ConcreteList {
  const l = findList(load("cards.html").querySelector("h4.price")!)!;
  return { container: selectorSetFor(l.container), item: l.item, fields: autoFields(l.items) };
}

describe("extractList", () => {
  it("extracts every card with the picked spec", () => {
    const rows = extractList(document, pickCards());
    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual({
      image: "https://shop.test/img/1.png",
      price: "$295.99",
      title: "Asus VivoBook",
      title_url: "https://shop.test/product/60",
      description: 'Asus VivoBook X441NA, 14", 4GB',
      review_count: "14 reviews",
      review_count_2: "14",
      rating: "3",
    });
  });

  it("reuses the spec on another page with the same structure", () => {
    const spec = pickCards();
    const card = (price: string, title: string) =>
      `<div class="col-md-4 product-wrapper"><div class="thumbnail"><img class="img-responsive" src="/x.png"><div class="caption"><h4 class="price">${price}</h4><h4><a class="title" href="/p">${title}</a></h4><p class="description">d</p></div><div class="ratings"><p class="review-count"><span itemprop="reviewCount">1</span> reviews</p><p data-rating="5"></p></div></div></div>`;
    const page2 = new DOMParser().parseFromString(
      `<body><nav></nav><div class="col-lg-9"><div class="row">${card("$1", "One")}${card("$2", "Two")}</div></div></body>`,
      "text/html",
    );
    const rows = extractList(page2, spec);
    expect(rows.map((r) => [r.price, r.title, r.rating])).toEqual([["$1", "One", "5"], ["$2", "Two", "5"]]);
  });

  it("finds the real list when an earlier unrelated div.row exists", () => {
    const spec = pickCards();
    const card = (t: string) => `<div class="col-md-4 product-wrapper"><div class="thumbnail"><h4 class="price">$1</h4><a class="title" href="/p">${t}</a></div></div>`;
    const page = new DOMParser().parseFromString(
      `<body><div class="row"><span>banner</span></div><div class="col-lg-9"><div class="row">${card("One")}${card("Two")}${card("Three")}</div></div></body>`,
      "text/html",
    );
    expect(extractList(page, spec).map((r) => r.title)).toEqual(["One", "Two", "Three"]);
  });

  it("returns [] when the container is gone", () => {
    const spec = pickCards();
    document.body.innerHTML = "<p>empty</p>";
    expect(extractList(document, spec)).toEqual([]);
  });
});
