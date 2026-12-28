import { describe, expect, it } from "vitest";
import { clean } from "@hasat/shared";
import { extractRow } from "../src/core/extract";
import { autoFields } from "../src/core/fields";
import { startPick } from "../src/content/picker";

describe("Trendyol-style e-commerce cards: field accuracy & noise reduction", () => {
  const cardsHtml = (n: number) =>
    `<div class="search-result-content">${Array.from({ length: n }, (_, i) => `
      <a class="product-card" href="/en/brand/product-${i}-p-${100 + i}">
        <div class="image-wrapper">
          <img class="p-img" src="https://cdn.example.com/prod-${i}.jpg" />
          <img class="star-icon" src="https://cdn.example.com/icons/emptystar.svg" />
        </div>
        <div class="info-wrapper">
          <span class="product-brand">Brand ${i % 3}</span>
          <span class="product-name">Blazer Jacket ${i}</span>
          <span class="description"><span class="orange">${i + 1}.2K</span> <span class="orange">items</span> added to cart!</span>
          <div class="sale-price-container">
            <div class="sale-price">
              <span class="integer-part">${20 + i}.</span>
              <span class="decimal-part">${15 + i}</span>
            </div>
            <div class="currency">€</div>
          </div>
        </div>
      </a>`).join("")}</div>`;

  it("merges split integer/decimal/currency price nodes into one price column with numeric price_amount", () => {
    document.body.innerHTML = cardsHtml(6);
    const items = [...document.querySelectorAll("a.product-card")];
    const fields = autoFields(items);
    const names = fields.map((f) => f.name);
    expect(names).toContain("price");
    expect(names).not.toContain("number");
    expect(names).not.toContain("div");

    const rawRows = items.map((it) => extractRow(it, fields));
    expect(rawRows[0].price).toBe("20.15 €");
    expect(rawRows[1].price).toBe("21.16 €");

    const cleaned = clean(rawRows);
    expect(cleaned.columns).toContain("price_amount");
    expect(cleaned.rows[0].price_amount).toBe(20.15);
    expect(cleaned.rows[1].price_amount).toBe(21.16);
  });

  it("does not duplicate inline formatted child spans already included in parent text", () => {
    document.body.innerHTML = cardsHtml(6);
    const items = [...document.querySelectorAll("a.product-card")];
    const fields = autoFields(items);
    const rows = items.map((it) => extractRow(it, fields));
    expect(rows[0].description).toBe("1.2K items added to cart!");
    // No separate columns holding just "1.2K" or "items"
    const values = Object.entries(rows[0]).filter(([k]) => k !== "description").map(([, v]) => v);
    expect(values).not.toContain("1.2K");
    expect(values).not.toContain("items");
  });

  it("drops constant decorative SVG icons while keeping real product images", () => {
    document.body.innerHTML = cardsHtml(6);
    const items = [...document.querySelectorAll("a.product-card")];
    const fields = autoFields(items);
    const rows = items.map((it) => extractRow(it, fields));
    const vals0 = Object.values(rows[0]).map(String);
    expect(vals0.some((v) => v.includes("prod-0.jpg"))).toBe(true);
    expect(vals0.some((v) => v.includes("emptystar.svg"))).toBe(false);
  });
});

describe("On-page picker UX: localization and live list count", () => {
  it("renders Turkish picker guidance when lang='tr' and English when lang='en'", () => {
    document.body.innerHTML = `<div class="list"><div class="card">A</div><div class="card">B</div><div class="card">C</div></div>`;
    const stopTr = startPick("list", () => {}, () => {}, "tr");
    const hostTr = document.documentElement.lastElementChild!;
    const textTr = hostTr.shadowRoot!.textContent ?? "";
    expect(textTr).toContain("Hasat");
    expect(textTr).toContain("Esc");
    expect(textTr).toMatch(/tıklayın|öğe/i);
    stopTr();

    const stopEn = startPick("list", () => {}, () => {}, "en");
    const hostEn = document.documentElement.lastElementChild!;
    const textEn = hostEn.shadowRoot!.textContent ?? "";
    expect(textEn).toBe("Hasat · click one item of the list · Esc to cancel");
    stopEn();
  });
});
