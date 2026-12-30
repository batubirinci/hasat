import { test, expect } from "vitest";
import { matchCatalogs, decisionRows } from "../src/core/catalogIdentity";
import type { Row } from "@hasat/shared";
const base: Row = { title: "Sample Laptop", brand: "Example", mpn: "P-300" };
const evalPair = (l: Row, r: Row) => matchCatalogs([{ ...base, ...l }], [{ ...base, ...r }]);
test.each([
  ["boolean variant", { variant: true }, { variant: false }],
  ["boolean size + checked ID", { gtin: "4006381333931", size: true }, { gtin: "4006381333931", size: false }],
  ["different RAM", { RAM: "8 GB" }, { RAM: "16 GB" }],
  ["different capacity units", { "Capacity (GB)": 128 }, { "Capacity (GB)": 256 }],
  ["different quantity same number, incompatible units", { "Capacity (GB)": 8 }, { "Capacity (TB)": 8 }],
  ["punctuation MPN", { mpn: "?" }, { mpn: "?" }],
  ["all-zero MPN", { mpn: "0000" }, { mpn: "0000" }],
  ["punctuation brand", { brand: "?", mpn: "1" }, { brand: "?", mpn: "1" }],
  ["unmapped option on one side", { "Anahtar türü": "lineer" }, {}],
  ["differing arbitrary option", { "H02 unique option": "16 GB" }, { "H02 unique option": "32 GB" }],
  [
    "unmapped long field has same prefix but different tail",
    { custom: "A".repeat(600) + "x" },
    { custom: "A".repeat(600) + "y" },
  ],
] as [string, Row, Row][])("no auto when %s", (_n, l, r) => expect(decisionRows(evalPair(l, r), {})).toHaveLength(0));
test.each([
  [
    "actual coded laptop with retailer-specific prices",
    { price: 990, sku: "store-1", url: "https://example.invalid/a" },
    { price: 1090, sku: "store-2", url: "https://example.invalid/b" },
  ],
  ["real non-placeholder all-digit manufacturer code", { mpn: "23071" }, { mpn: "23071" }],
  [
    "equal RAM/storage values in matching units",
    { "RAM (GB)": 8, "Capacity (GB)": 256 },
    { "RAM (GB)": 8, "Capacity (GB)": 256 },
  ],
  [
    "unrelated code not needed when true GTIN agrees",
    { brand: "", mpn: "", gtin: "4006381333931" },
    { brand: "", mpn: "", ean: "04006381333931" },
  ],
] as [string, Row, Row][])("keeps strong positive: %s", (_n, l, r) => expect(decisionRows(evalPair(l, r), {})).toHaveLength(1));
test("different recognized RAM is non-confirmable; RAM and storage are separate", () => {
  const variant = evalPair({ "RAM (GB)": 8, storage: "256 GB" }, { "RAM (GB)": 16, storage: "256 GB" });
  expect(variant.pairs).toHaveLength(0);
});
test("JSON numeric identifiers beyond 53 bits abstain even after source rounding; string identifiers remain exact", () => {
  const a = JSON.parse('{"mpn":9007199254740992}'),
    b = JSON.parse('{"mpn":9007199254740993}');
  expect(a.mpn).toEqual(b.mpn);
  expect(decisionRows(evalPair(a, b), {})).toHaveLength(0);
  expect(decisionRows(evalPair({ mpn: "9007199254740993" }, { mpn: "9007199254740993" }), {})).toHaveLength(1);
  expect(decisionRows(evalPair({ mpn: "9007199254740992" }, { mpn: "9007199254740993" }), {})).toHaveLength(0);
});
