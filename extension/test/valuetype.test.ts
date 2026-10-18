import { describe, expect, it } from "vitest";
import { columnType, valueType } from "../src/core/valuetype";

describe("valueType", () => {
  it.each([
    ["$295.99", "price"],
    ["1.299,00 €", "price"],
    ["249,90 TL", "price"],
    ["ada@example.io", "email"],
    ["2026-10-19", "date"],
    ["19.10.2026", "date"],
    ["Oct 19, 2026", "date"],
    ["14", "number"],
    ["4.8", "number"],
    ["+90 212 555 12 34", "phone"],
    ["Asus VivoBook", null],
    ["", null],
  ])("%s → %s", (v, t) => expect(valueType(v)).toBe(t));
});

describe("columnType", () => {
  it("needs 80% agreement among non-empty values", () => {
    expect(columnType(["14", "8", "", " 2 "])).toBe("number");
    expect(columnType(["14", "n/a"])).toBe("text");
  });
});
