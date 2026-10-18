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
    expect(readValue(img('<img src="/x.png" data-src="/y.png">'), "src")).toBe("https://shop.test/x.png");
  });
});
