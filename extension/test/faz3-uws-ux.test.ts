import { describe, expect, it } from "vitest";
import { imageFileName } from "@hasat/shared";
import { mergeColumns } from "../src/core/arrange";
import { formatImageFilename } from "../src/core/images";
import { parseSitemapLocs } from "../src/ui/sidepanel/PageTool";

describe("Faz 3: UWS UX parity helpers", () => {
  it("mergeColumns joins two columns with separator, preserves source columns, and deduplicates name", () => {
    const cols = ["brand", "name", "price"];
    const rows = [
      { brand: "Trendyol", name: "Blazer", price: "36.46€" },
      { brand: "Koton", name: "", price: "22.00€" },
    ];
    const res = mergeColumns(cols, rows, ["brand", "name"], "full_title", " - ");
    expect(res.columns).toEqual(["brand", "name", "full_title", "price"]);
    expect(res.rows[0].full_title).toBe("Trendyol - Blazer");
    expect(res.rows[1].full_title).toBe("Koton");
  });

  it("parseSitemapLocs extracts unique HTTP(S) URLs from sitemap XML", () => {
    const xml = `<urlset>
      <url><loc>https://shop.test/p-1</loc></url>
      <url><loc>https://shop.test/p-2</loc></url>
      <url><loc>https://shop.test/p-1</loc></url>
      <url><loc>javascript:alert(1)</loc></url>
    </urlset>`;
    expect(parseSitemapLocs(xml)).toEqual(["https://shop.test/p-1", "https://shop.test/p-2"]);
  });

  it("formatImageFilename builds safe multi-column filenames preserving extension", () => {
    const row = { brand: "Trendyol Collection", name: "Vizon Blazer / XL" };
    expect(formatImageFilename("{brand}-{name}-{i}", row, 0, "https://cdn.test/img.webp?v=2")).toBe("Trendyol-Collection-Vizon-Blazer-XL-1.webp");
  });

  it("imageFileName supports {i} alias alongside {group} and {host}", () => {
    const row = { url: "https://cdn.shop.test/hero-photo.png", page: "https://shop.test/catalog", group: "800x600", alt: "Hero" };
    expect(imageFileName("{group}-{i}-{host}", row, 2)).toBe("800x600-2-shop.test.png");
  });
});
