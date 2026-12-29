import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { setLang } from "../src/ui/i18n";
import {
  buildSitemapTree,
  fetchSitemapUrls,
  filterSitemapUrls,
  parseSitemapXml,
  SitemapTree,
} from "../src/ui/sidepanel/SitemapTree";
import { click, render } from "./render";

function setInput(el: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("Phase 6 WP1: Sitemap Explorer Tree", () => {
  it("parseSitemapXml distinguishes urlset vs sitemapindex and decodes XML entities", () => {
    const idx = `<?xml version="1.0"?><sitemapindex>
      <sitemap><loc>https://shop.test/sitemap-products.xml</loc></sitemap>
      <sitemap><loc>https://shop.test/sitemap-blog.xml</loc></sitemap>
    </sitemapindex>`;
    expect(parseSitemapXml(idx)).toEqual({
      kind: "index",
      locs: ["https://shop.test/sitemap-products.xml", "https://shop.test/sitemap-blog.xml"],
    });

    const urlset = `<urlset>
      <url><loc>https://shop.test/products/a?x=1&amp;y=2</loc></url>
      <url><loc>https://shop.test/products/a?x=1&amp;y=2</loc></url>
      <url><loc>javascript:alert(1)</loc></url>
    </urlset>`;
    expect(parseSitemapXml(urlset)).toEqual({
      kind: "urlset",
      locs: ["https://shop.test/products/a?x=1&y=2"],
    });
  });

  it("fetchSitemapUrls expands same-origin sitemap index with caps and ignores cross-origin children", async () => {
    const responses: Record<string, string> = {
      "https://shop.test/sitemap.xml": `<sitemapindex>
        <sitemap><loc>https://shop.test/s-1.xml</loc></sitemap>
        <sitemap><loc>https://evil.test/s-evil.xml</loc></sitemap>
        <sitemap><loc>https://shop.test/s-2.xml</loc></sitemap>
        <sitemap><loc>https://shop.test/s-3.xml</loc></sitemap>
      </sitemapindex>`,
      "https://shop.test/s-1.xml": `<urlset>
        <url><loc>https://shop.test/products/1</loc></url>
        <url><loc>https://shop.test/products/2</loc></url>
      </urlset>`,
      "https://shop.test/s-2.xml": `<urlset>
        <url><loc>https://shop.test/blog/post-1</loc></url>
      </urlset>`,
      "https://shop.test/s-3.xml": `<urlset>
        <url><loc>https://shop.test/should-not-fetch</loc></url>
      </urlset>`,
    };
    const fakeFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = responses[url];
      return new Response(body ?? "", { status: body ? 200 : 404 });
    });

    const res = await fetchSitemapUrls("https://shop.test", fakeFetch as typeof fetch, { maxChildSitemaps: 2, maxUrls: 50 });
    expect(res.subSitemaps).toBe(2);
    expect(res.truncated).toBe(true);
    expect(res.urls).toEqual([
      "https://shop.test/products/1",
      "https://shop.test/products/2",
      "https://shop.test/blog/post-1",
    ]);
    expect(fakeFetch).not.toHaveBeenCalledWith("https://evil.test/s-evil.xml");
    expect(fakeFetch).not.toHaveBeenCalledWith("https://shop.test/s-3.xml");
  });

  it("buildSitemapTree groups URLs by path prefix and filterSitemapUrls supports text + regex safely", () => {
    const urls = [
      "https://shop.test/products/shoe-1",
      "https://shop.test/products/shoe-2",
      "https://shop.test/blog/2026/news",
      "https://shop.test/about",
    ];
    const groups = buildSitemapTree(urls);
    expect(groups.map((g) => [g.prefix, g.urls.length])).toEqual([
      ["/products", 2],
      ["/", 1],
      ["/blog", 1],
    ]);

    expect(filterSitemapUrls(urls, "shoe", false).urls).toEqual([
      "https://shop.test/products/shoe-1",
      "https://shop.test/products/shoe-2",
    ]);
    expect(filterSitemapUrls(urls, "shoe-[2]$", true).urls).toEqual(["https://shop.test/products/shoe-2"]);
    expect(filterSitemapUrls(urls, "[invalid(", true).regexError).toBeTruthy();
  });

  it("renders collapsible SitemapTree, filters, toggles folder/URL checkboxes, and imports selected URLs", () => {
    setLang("tr");
    const urls = [
      "https://shop.test/products/alpha",
      "https://shop.test/products/beta",
      "https://shop.test/blog/launch",
    ];
    const onImport = vi.fn();
    const onClose = vi.fn();
    const { el } = render(<SitemapTree urls={urls} subSitemaps={2} onImport={onImport} onClose={onClose} />);

    // Both groups present
    const productsGroupCb = el.querySelector<HTMLInputElement>('input[data-sitemap-group="/products"]')!;
    const blogGroupCb = el.querySelector<HTMLInputElement>('input[data-sitemap-group="/blog"]')!;
    expect(productsGroupCb).toBeTruthy();
    expect(blogGroupCb).toBeTruthy();

    // Uncheck /blog group -> only /products URLs remain selected (2)
    click(blogGroupCb);
    const importBtn = el.querySelector<HTMLButtonElement>("button[data-sitemap-import]")!;
    expect(importBtn.textContent).toContain("2");

    // Expand /products and uncheck alpha
    const toggleBtn = el.querySelector<HTMLButtonElement>('button[data-sitemap-toggle="/products"]')!;
    click(toggleBtn);
    const alphaCb = el.querySelector<HTMLInputElement>('input[data-sitemap-url="https://shop.test/products/alpha"]')!;
    expect(alphaCb).toBeTruthy();
    click(alphaCb);

    // Filter with regex
    const filterInput = el.querySelector<HTMLInputElement>("input[data-sitemap-filter]")!;
    const regexToggle = el.querySelector<HTMLInputElement>("input[data-sitemap-regex]")!;
    click(regexToggle);
    setInput(filterInput, "beta$");
    expect(el.querySelector('input[data-sitemap-group="/blog"]')).toBeNull();

    // Import selected -> only beta
    click(importBtn);
    expect(onImport).toHaveBeenCalledWith(["https://shop.test/products/beta"]);
  });
});
