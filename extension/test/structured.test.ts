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

  it("prefers the Product over WebPage subtypes in a Yoast-style graph", () => {
    const doc = parse(`<head><script type="application/ld+json">{"@graph":[{"@type":["WebPage","ItemPage"],"name":"Page"},{"@type":"Product","name":"Prod","offers":{"price":"5"}}]}</script></head><body></body>`);
    expect(automaticExtract(doc)).toMatchObject({ type: "Product", name: "Prod", price: "5" });
  });

  it("without a preferred type, skips *Page entities and boilerplate", () => {
    const doc = parse(`<head><script type="application/ld+json">[{"@type":"CollectionPage","name":"C"},{"@type":"WebSite"},{"@type":"Thing","name":"T"}]</script></head><body></body>`);
    expect(automaticExtract(doc)).toMatchObject({ name: "T" });
  });

  it("makes microdata href/src absolute", () => {
    const doc = parse(`<body><div itemscope itemtype="https://schema.org/Product"><img itemprop="image" src="/a.png"><a itemprop="url" href="/p/1">x</a></div></body>`);
    expect(automaticExtract(doc)).toEqual({ type: "Product", image: "https://shop.test/a.png", url: "https://shop.test/p/1" });
  });

  it("makes JSON-LD image and url absolute", () => {
    const doc = parse(`<head><script type="application/ld+json">{"@type":"Product","name":"P","image":["/i.png"],"url":"/p/1"}</script></head><body></body>`);
    expect(automaticExtract(doc)).toMatchObject({ image: "https://shop.test/i.png", url: "https://shop.test/p/1" });
  });

  it("makes url-like microdata content absolute but leaves other content alone", () => {
    const doc = parse(`<body><div itemscope itemtype="https://schema.org/Product"><meta itemprop="image" content="/a.png"><meta itemprop="url" content="/p/1">
      <meta itemprop="sku" content="/x/1"><meta itemprop="priceCurrency" content="USD"></div></body>`);
    expect(automaticExtract(doc)).toEqual({ type: "Product", image: "https://shop.test/a.png", url: "https://shop.test/p/1", sku: "/x/1", currency: "USD" });
  });

  const ld = (...blocks: unknown[]) => parse(`<head>${blocks.map((b) => `<script type="application/ld+json">${JSON.stringify(b)}</script>`).join("")}</head><body></body>`);

  it("the main object keeps its other scalar properties: nested objects as a.b, lists of text joined with '; ', JSON-LD keywords and lists of objects left out (a Dribbble video shot)", () => {
    const video = {
      "@context": "https://schema.org/",
      "@type": "VideoObject",
      name: "BURGY — Burger Delivery Website UI/UX Design",
      contentUrl: "https://cdn.dribbble.com/userupload/47763854/file/057b.mp4",
      creator: { "@type": "Person", name: "VibeStyle" },
      thumbnailUrl: ["https://cdn.dribbble.com/userupload/47763854/file/still-b73e.png", "/still-2.png"],
      uploadDate: "2026-05-18 04:40:40 -0400",
      duration: "PT12S",
      isFamilyFriendly: true,
      interactionStatistic: [{ "@type": "InteractionCounter", userInteractionCount: 5 }],
    };
    expect(automaticExtract(ld(video))).toEqual({
      type: "VideoObject",
      name: "BURGY — Burger Delivery Website UI/UX Design",
      contentUrl: "https://cdn.dribbble.com/userupload/47763854/file/057b.mp4",
      "creator.name": "VibeStyle",
      thumbnailUrl: "https://cdn.dribbble.com/userupload/47763854/file/still-b73e.png; https://shop.test/still-2.png",
      uploadDate: "2026-05-18 04:40:40 -0400",
      duration: "PT12S",
      isFamilyFriendly: "true",
    });
  });

  it("an ImageObject or VideoObject is the main object when the page has no other (a Dribbble image shot: ImageObjects only)", () => {
    const img = (n: number) => ({ "@context": "https://schema.org/", "@type": "ImageObject", contentUrl: `https://cdn.dribbble.com/userupload/4821967${n}/file/a.png`, creator: { "@type": "Person", name: "Rama Zuldi" } });
    expect(automaticExtract(ld(img(4), img(3)))).toEqual({ type: "ImageObject", contentUrl: "https://cdn.dribbble.com/userupload/48219674/file/a.png", "creator.name": "Rama Zuldi" });
    // …but never over the object it illustrates: a product's or an article's image stays a column of it
    const product = { "@type": "Product", name: "Lamp", image: { "@type": "ImageObject", url: "/lamp.png", width: 800 }, gtin13: "4006381333931", color: "red", weight: { "@type": "QuantitativeValue", value: 1.2, unitCode: "KGM" }, review: [{ "@type": "Review", reviewBody: "ok" }] };
    expect(automaticExtract(ld({ "@type": "ImageObject", contentUrl: "https://shop.test/hero.png" }, product))).toEqual({
      type: "Product",
      name: "Lamp",
      image: "https://shop.test/lamp.png",
      gtin13: "4006381333931",
      color: "red",
      "weight.value": "1.2",
      "weight.unitCode": "KGM",
    });
    const article = {
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "WebPage", "@id": "https://blog.test/a#page", primaryImageOfPage: { "@id": "https://blog.test/a#img" } },
        { "@type": "ImageObject", "@id": "https://blog.test/a#img", url: "https://blog.test/a.png" },
        {
          "@type": "NewsArticle",
          headline: "Hello",
          author: { "@type": "Person", name: "Ada" },
          datePublished: "2026-10-01",
          dateModified: "2026-10-02",
          publisher: { "@type": "Organization", name: "Blog", logo: { "@type": "ImageObject", url: "/logo.png" } },
          wordCount: 1200,
          mainEntityOfPage: { "@id": "https://blog.test/a#page" },
        },
      ],
    };
    expect(automaticExtract(ld(article))).toEqual({
      type: "NewsArticle",
      name: "Hello",
      author: "Ada",
      date_published: "2026-10-01",
      dateModified: "2026-10-02",
      "publisher.name": "Blog",
      "publisher.logo.url": "https://shop.test/logo.png",
      wordCount: "1200",
    });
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

describe("pageMetadata urls", () => {
  it("makes canonical and og:image absolute", () => {
    const doc = parse('<head><link rel="canonical" href="/x"><meta property="og:image" content="/i.png"></head><body></body>');
    expect(pageMetadata(doc)).toMatchObject({ canonical_url: "https://shop.test/x", image: "https://shop.test/i.png" });
  });
});

describe("phones", () => {
  it("keeps a country code in its own inline element attached to the number", () => {
    expect(phones(parse("<body><p><span>+90</span><span> 212 555 1234</span></p></body>"))).toEqual({ phones: "+90 212 555 1234" });
  });

  it("collects tel: links and text numbers, skipping dates and short numbers", () => {
    const doc = parse('<body><p>Call +90 212 555 12 34 or (212) 555-1234.</p><p>Updated 2026-10-19, order 12345.</p><a href="tel:+905321112233">Mobile</a></body>');
    expect(phones(doc)).toEqual({ phones: "+905321112233; +90 212 555 12 34; (212) 555-1234" });
  });

  it("ignores script text, timestamps, thousand-grouped prices and numbers glued across cells", () => {
    const doc = parse('<body><script>var t=1729350000000, sku="40123456";</script><table><tr><td>12.500.000</td><td>x</td></tr><tr><td>1234</td><td>5678</td></tr></table><p>Call +90 212 555 12 34</p></body>');
    expect(phones(doc)).toEqual({ phones: "+90 212 555 12 34" });
  });
});
