import { describe, expect, it } from "vitest";
import { automaticExtract, pageMetadata, phones } from "../src/core/structured";

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");

describe("automaticExtract", () => {
  it("reads a Product from JSON-LD inside @graph", () => {
    const doc = parse(`<head><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite","name":"Shop"},
      {"@type":"Product","name":"Asus VivoBook","description":"14 inch","sku":"X441","brand":{"@type":"Brand","name":"Asus"},
       "image":["https://shop.test/1.png"],"offers":{"@type":"Offer","price":"295.99","priceCurrency":"USD","availability":"https://schema.org/InStock"},
       "aggregateRating":{"@type":"AggregateRating","ratingValue":"3","reviewCount":"14"}}]}</script></head><body></body>`);
    expect(automaticExtract(doc)).toEqual({
      type: "Product", name: "Asus VivoBook", description: "14 inch", price: "295.99", currency: "USD", availability: "InStock",
      rating: "3", review_count: "14", image: "https://shop.test/1.png", sku: "X441", brand: "Asus",
    });
  });

  it("falls back to microdata (webscraper.io-style product page)", () => {
    const doc = parse(`<body><div itemscope itemtype="https://schema.org/Product"><h1 itemprop="name">Packard 255 G2</h1>
      <p itemprop="description">15.6", AMD E2</p>
      <div itemprop="offers" itemscope itemtype="https://schema.org/Offer"><span itemprop="price">416.99</span><meta itemprop="priceCurrency" content="USD"></div>
      <div itemprop="aggregateRating" itemscope itemtype="https://schema.org/AggregateRating"><span itemprop="reviewCount">2</span></div></div></body>`);
    expect(automaticExtract(doc)).toEqual({ type: "Product", name: "Packard 255 G2", description: '15.6", AMD E2', price: "416.99", currency: "USD", review_count: "2" });
  });

  it("returns {} with no structured data", () => {
    expect(automaticExtract(parse("<body><p>x</p></body>"))).toEqual({});
  });
});

describe("pageMetadata", () => {
  it("collects meta, canonical, lang, h1 and schema types", () => {
    const doc = parse(`<html lang="en"><head><title>Hello World | Blog</title><meta name="description" content="A post">
      <meta property="og:title" content="Hello World"><meta property="og:type" content="article"><meta property="og:site_name" content="Blog">
      <meta property="article:published_time" content="2026-10-01"><link rel="canonical" href="https://blog.test/hello"><link rel="icon" href="/favicon.ico">
      <script type="application/ld+json">{"@type":"BlogPosting","author":{"@type":"Person","name":"Ada"}}</script></head><body><h1> Hello   World </h1></body></html>`);
    const m = pageMetadata(doc);
    expect(m).toMatchObject({
      title: "Hello World", description: "A post", page_type: "article", site_name: "Blog", author: "Ada",
      published_date: "2026-10-01", canonical_url: "https://blog.test/hello", language: "en", title_tag: "Hello World | Blog",
      h1: "Hello World", schema_types: "BlogPosting",
    });
    expect(m.favicon).toMatch(/favicon\.ico$/);
  });
});

describe("phones", () => {
  it("collects tel: links and text numbers, skipping dates and short numbers", () => {
    const doc = parse('<body><p>Call +90 212 555 12 34 or (212) 555-1234.</p><p>Updated 2026-10-19, order 12345.</p><a href="tel:+905321112233">Mobile</a></body>');
    expect(phones(doc)).toEqual({ phones: "+905321112233; +90 212 555 12 34; (212) 555-1234" });
  });
});
