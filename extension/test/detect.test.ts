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

  it("returns null when nothing repeats", () => {
    document.body.innerHTML = "<div><p>only</p></div>";
    expect(findList(document.querySelector("p")!)).toBeNull();
  });
});
