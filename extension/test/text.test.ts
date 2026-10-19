import { describe, expect, it } from "vitest";
import { DEFAULT_TEXT } from "@scraper61/shared";
import { mainText } from "../src/core/text";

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
});
