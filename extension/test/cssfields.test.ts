import { describe, expect, it } from "vitest";
import { checkCss, cssFields } from "../src/core/fields";

describe("cssFields", () => {
  it("turns agent-provided CSS fields into Fields (text by default)", () => {
    expect(cssFields([{ name: "price", css: "h4.price" }, { name: "link", css: "a.title", attr: "href" }])).toEqual([
      { name: "price", selector: { candidates: [{ type: "css", value: "h4.price" }] }, attr: "text", type: "text" },
      { name: "link", selector: { candidates: [{ type: "css", value: "a.title" }] }, attr: "href", type: "text" },
    ]);
  });

  it(":scope alone is the list item itself (a field on the root of the item)", () => {
    expect(cssFields([{ name: "self", css: ":scope", attr: "data-id" }])).toEqual([{ name: "self", selector: null, attr: "data-id", type: "text" }]);
    expect(() => checkCss(cssFields([{ name: "self", css: ":scope" }]))).not.toThrow();
  });

  it("checkCss names the field whose CSS does not parse", () => {
    expect(() => checkCss(cssFields([{ name: "ok", css: ":scope > a.title" }]))).not.toThrow();
    expect(() => checkCss(cssFields([{ name: "ok", css: "a" }, { name: "bad", css: "a[" }]))).toThrow("invalid css for field bad: a[");
  });
});
