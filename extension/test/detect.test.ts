import { describe, expect, it } from "vitest";
import { load } from "./load";
import { findList } from "../src/core/detect";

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
