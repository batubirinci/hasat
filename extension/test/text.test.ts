import { describe, expect, it } from "vitest";
import { DEFAULT_TEXT } from "@hasat/shared";
import { mainText, mainTextPage } from "../src/core/text";

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");
const article = `<html lang="en"><head><title>Post</title><meta name="description" content="About things"></head><body>
  <header><nav><a href="/">Home</a> <a href="/blog">Blog</a></nav></header>
  <div class="layout"><aside>Related: other posts and more links here</aside>
    <div class="content"><h1>The post</h1>
      <p>First paragraph of the article with enough words to count as content.</p>
      <div class="ad-slot">Buy now! Sponsored offer of the day.</div>
      <p>Second   paragraph,
         spread over lines, still part of the article body.</p>
    </div>
  </div>
  <footer>© 2026 Blog Inc · Imprint</footer><script>var x = 1</script></body></html>`;

describe("mainText", () => {
  it("the main content without navigation, ads and scripts; word count; metadata", () => {
    const r = mainText(parse(article), DEFAULT_TEXT);
    expect(r.text).toBe("The post\nFirst paragraph of the article with enough words to count as content.\nSecond paragraph, spread over lines, still part of the article body.");
    expect(r.word_count).toBe("25");
    expect(r).toMatchObject({ title: "Post", description: "About things", language: "en" });
  });

  it("keeps navigation and ads when told; without metadata only the title", () => {
    const r = mainText(parse(article), { cleanText: true, removeAds: false, removeNavigation: false, includeMetadata: false });
    expect(r.text).toContain("Sponsored offer");
    expect(Object.keys(r)).toEqual(["title", "text", "word_count"]);
  });

  it("an ad-like class on a wrapper holding the article or most of the text keeps it; a small ad block still goes", () => {
    const para = "<p>A paragraph of the article that is long enough to count as real content here.</p>";
    const a = mainText(parse(`<body><div class="social-share-enabled"><article><h1>T</h1>${para.repeat(4)}</article></div><div class="share-bar">Share this</div></body>`), DEFAULT_TEXT);
    expect(a.text).toContain("A paragraph of the article");
    expect(a.text).not.toContain("Share this");
    const b = mainText(parse(`<body><div id="has-cookie-banner"><div class="content">${para.repeat(4)}</div></div><div class="promo">Buy now</div></body>`), DEFAULT_TEXT);
    expect(b.text).toContain("A paragraph of the article");
    expect(b.text).not.toContain("Buy now");
  });

  it("skips content the page does not render (display:none, hidden, visibility:hidden)", () => {
    document.body.innerHTML = `<article><h1>Title</h1><p>Visible paragraph that is long enough to be the main content of this page.</p>
      <div id="catlinks" style="display:none"><p>Hidden categories: Foo</p></div><p hidden>Hidden attribute text</p><p style="visibility:hidden">Invisible text</p></article>`;
    const r = mainText(document, DEFAULT_TEXT);
    expect(r.text).toBe("Title\nVisible paragraph that is long enough to be the main content of this page.");
    expect(document.querySelector("[data-s61-hidden]")).toBeNull(); // the live page is left as it was
  });

  it("mainTextPage also counts the words the whole page shows (after scripts, navigation and ads are removed)", () => {
    const para = "<p>A paragraph of the article that is long enough to count as real content here.</p>";
    // links are not paragraphs, so the story stays the main block while the page shows 320 more words
    const links = '<a href="/x">another story link here</a> '.repeat(80);
    const doc = parse(`<body><nav>Home Blog</nav><div class="story">${para}</div><div class="more">${links}</div><script>var x</script></body>`);
    const { row, pageWords } = mainTextPage(doc, DEFAULT_TEXT);
    expect(row.word_count).toBe("15");
    expect(pageWords).toBeGreaterThan(300);
    expect(mainText(doc, DEFAULT_TEXT)).toEqual(row);
  });
});
