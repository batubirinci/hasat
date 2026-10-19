import { describe, expect, it } from "vitest";
import { imageFileName } from "@scraper61/shared";
import { collectImages, imageRow, largestSrc, sizeCategory, sizeGroup } from "../src/core/images";

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");

describe("collectImages", () => {
  it("img, lazy data-src, the largest srcset candidate, picture sources, CSS backgrounds and og:image — once each, http(s) only", async () => {
    const doc = parse(`<head><base href="https://shop.test/p/"><meta property="og:image" content="https://cdn.test/og.jpg"></head><body>
      <img src="a.png" width="300" height="200" alt=" A  photo ">
      <img src="data:image/gif;base64,R0lGOD" data-src="/lazy.jpg" width="100" height="100">
      <img srcset="s-1x.jpg 1x, s-2x.jpg 2x" src="s-1x.jpg">
      <picture><source srcset="/w400.webp 400w, /w800.webp 800w"><img src="a.png"></picture>
      <div style="background-image: url('/bg.jpg')"></div></body>`);
    const urls = (await collectImages(doc, 0)).map((i) => [i.url, i.source, i.width, i.height, i.alt]);
    expect(urls).toEqual([
      ["https://shop.test/p/a.png", "img", 300, 200, "A photo"],
      ["https://shop.test/lazy.jpg", "img", 100, 100, ""],
      ["https://shop.test/p/s-2x.jpg", "img", 0, 0, ""],
      ["https://shop.test/p/s-1x.jpg", "img", 0, 0, ""],
      ["https://shop.test/w800.webp", "img", 0, 0, ""],
      ["https://shop.test/bg.jpg", "background", 0, 0, ""],
      ["https://cdn.test/og.jpg", "meta", 0, 0, ""],
    ]);
  });

  it("largestSrc picks by descriptor", () => {
    expect(largestSrc("a.jpg 320w, b.jpg 1024w, c.jpg 640w")).toBe("b.jpg");
    expect(largestSrc("a.jpg")).toBe("a.jpg");
    expect(largestSrc(null)).toBe("");
    expect(largestSrc("a.jpg 320w,b.jpg 1024w")).toBe("b.jpg");
    expect(largestSrc("https://cdn.test/w_320,h_200/a.jpg 320w, https://cdn.test/w_1024,h_640/a.jpg 1024w")).toBe("https://cdn.test/w_1024,h_640/a.jpg");
    expect(largestSrc("a.jpg, b.jpg 2x")).toBe("b.jpg");
    expect(largestSrc("a.jpg,, b.jpg")).toBe("a.jpg");
  });
});

describe("groups and names", () => {
  it("groups sizes within ±15% under the group's first size; size categories", () => {
    const reps: [number, number][] = [];
    expect([sizeGroup(reps, 300, 200), sizeGroup(reps, 320, 210), sizeGroup(reps, 400, 200), sizeGroup(reps, 0, 0)]).toEqual(["300x200", "300x200", "400x200", "unknown"]);
    expect([sizeCategory(32, 32), sizeCategory(200, 100), sizeCategory(500, 300), sizeCategory(1200, 800), sizeCategory(0, 0)]).toEqual(["icon", "small", "medium", "large", "unknown"]);
    expect(imageRow({ url: "https://s.test/a.png", width: 300, height: 200, alt: "x", source: "img" }, "https://s.test/", [])).toEqual({
      url: "https://s.test/a.png", width: "300", height: "200", alt: "x", page: "https://s.test/", group: "300x200", size: "medium", source: "img",
    });
  });

  it("file names from a multi-column template: safe characters, the URL's extension", () => {
    const row = { url: "https://cdn.test/img/Red%20Shoe.PNG?v=2", page: "https://shop.test/p/1", alt: "Red shoe / side", width: "300", height: "200" };
    expect(imageFileName("{index}-{name}", row, 3)).toBe("3-Red_Shoe.png");
    expect(imageFileName("{host}_{alt}_{width}x{height}", row, 1)).toBe("shop.test_Red_shoe_side_300x200.png");
    expect(imageFileName("../{missing}", { url: "https://cdn.test/x", page: "" }, 7, "webp")).toBe("7.webp");
  });
});
