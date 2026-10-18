import { describe, expect, it } from "vitest";
import { cssFields } from "../src/core/fields";

describe("cssFields", () => {
  it("turns agent-provided CSS fields into Fields (text by default)", () => {
    expect(cssFields([{ name: "price", css: "h4.price" }, { name: "link", css: "a.title", attr: "href" }])).toEqual([
      { name: "price", selector: { candidates: [{ type: "css", value: "h4.price" }] }, attr: "text", type: "text" },
      { name: "link", selector: { candidates: [{ type: "css", value: "a.title" }] }, attr: "href", type: "text" },
    ]);
  });
});
