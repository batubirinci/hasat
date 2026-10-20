import { describe, expect, it } from "vitest";
import { readValue } from "../src/core/dom";

const img = (html: string) => {
  document.body.innerHTML = html;
  return document.querySelector("img")!;
};

describe("readValue src", () => {
  it("skips data: placeholders and reads lazy-load attributes", () => {
    expect(readValue(img('<img src="data:image/gif;base64,R0lG" data-src="/real.jpg">'), "src")).toBe("https://shop.test/real.jpg");
  });

  it("falls back to the first srcset URL and keeps plain src", () => {
    expect(readValue(img('<img src="data:image/gif;base64,R0lG" data-srcset="/a.jpg 1x, /b.jpg 2x">'), "src")).toBe("https://shop.test/a.jpg");
    expect(readValue(img('<img src="/x.png">'), "src")).toBe("https://shop.test/x.png");
  });

  it("prefers lazy-load attributes over a placeholder src", () => {
    expect(readValue(img('<img src="/blank.gif" data-src="/real.jpg">'), "src")).toBe("https://shop.test/real.jpg");
    expect(readValue(img('<img src="/a.jpg" data-original="/b.jpg">'), "src")).toBe("https://shop.test/b.jpg");
    expect(readValue(img('<img src="/img/placeholder.png" srcset="/r.jpg 1x">'), "src")).toBe("https://shop.test/r.jpg");
    expect(readValue(img('<img src="/a.jpg" data-srcset="/c.jpg 1x, /d.jpg 2x">'), "src")).toBe("https://shop.test/c.jpg");
    expect(readValue(img('<img src="/blank.gif">'), "src")).toBe("https://shop.test/blank.gif");
  });
});

describe("readValue title", () => {
  it("falls back to the text when the element has no title", () => {
    document.body.innerHTML = '<a title=" Asus  VivoBook Max ">Asus VivoBook...</a><a>Dell  XPS</a>';
    const [a, b] = [...document.body.children];
    expect([readValue(a, "title"), readValue(b, "title")]).toEqual(["Asus VivoBook Max", "Dell XPS"]);
  });
});
