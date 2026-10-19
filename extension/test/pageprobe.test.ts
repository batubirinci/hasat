import { describe, expect, it } from "vitest";
import { MAX_PROBE_NODES, probePage, wordEstimate } from "../src/content/probe";
import { load } from "./load";

describe("content probe command", () => {
  it("reports Shopify markers, the best list and a word estimate, without touching the DOM", () => {
    const doc = load("cards.html");
    doc.head.insertAdjacentHTML("beforeend", '<link rel="stylesheet" href="https://cdn.shopify.com/s/files/theme.css">');
    const before = doc.documentElement.outerHTML;
    const facts = probePage(doc);
    expect(facts.shopify).toBe(true);
    expect(facts.list?.count).toBeGreaterThanOrEqual(3);
    expect(facts.words).toBeGreaterThan(0);
    expect(doc.documentElement.outerHTML).toBe(before);
  });
  it("estimates words from article / main / [role=main], else the body", () => {
    document.body.innerHTML = "<nav>one two three</nav><main>four five  six\nseven</main>";
    expect(wordEstimate(document)).toBe(4);
    document.body.innerHTML = "<div>one two three</div>";
    expect(wordEstimate(document)).toBe(3);
  });
  it("on a huge page skips list and text probing (no list, no words) but still sees Shopify", () => {
    document.head.innerHTML = '<meta name="shopify-digital-wallet" content="x">';
    document.body.innerHTML = `<ul>${"<li><a href='/p'>item text here</a></li>".repeat(MAX_PROBE_NODES / 2)}</ul>`;
    expect(probePage(document)).toEqual({ shopify: true, list: null, words: 0 });
  });
});
