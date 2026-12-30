import { expect, test } from "vitest";
import cases from "./fixtures/catalog-identity-100.json";
import { parseRoute } from "../src/ui/masa/route";
import { matchCatalogs, decisionRows } from "../src/core/catalogIdentity";
import type { Row } from "@hasat/shared";

test("catalog matching is a real Masa route", () => expect(parseRoute("#/catalog-match")).toEqual({ page: "catalog-match" }));
test("frozen 100 pairs (20 variant traps): ≥98% precision, ≥50% automatic coverage, ≥75% recall", () => {
  const data = cases as unknown as { left: Row; right: Row; same: boolean; variantTrap: boolean }[];
  let tp = 0,
    fp = 0,
    trap = 0;
  // Whole crossed catalogs, not 100 isolated 1×1 tests. Permute the right side; index coincidence is not evidence.
  const perm = data.map((_, i) => (i * 37 + 3) % 100);
  const out = matchCatalogs(
    data.map((c) => c.left),
    perm.map((i) => data[i].right),
  );
  for (const p of out.pairs.filter((p) => p.kind === "auto")) {
    if (perm[p.b] === p.a && data[p.a].same) tp++;
    else {
      fp++;
      if (data[p.a].variantTrap) trap++;
    }
  }
  expect(data).toHaveLength(100);
  expect(data.filter((x) => x.variantTrap)).toHaveLength(20);
  expect(trap).toBe(0);
  expect(tp / (tp + fp)).toBeGreaterThanOrEqual(0.98);
  expect((tp + fp) / 100).toBeGreaterThanOrEqual(0.5);
  expect(tp / data.filter((x) => x.same).length).toBeGreaterThanOrEqual(0.75);
  console.info(
    "H02_EVAL",
    JSON.stringify({
      n: 100,
      positive: data.filter((x) => x.same).length,
      tp,
      fp,
      trap,
      unassignedLeft: 100 - tp - fp,
      reviewPairs: out.pairs.filter((p) => p.kind === "review").length,
    }),
  );
});
test("cross-catalog collisions aren't auto, decisions are one-to-one, no input modification", () => {
  const a = Object.freeze({ title: "Ova", brand: "C", mpn: "M-18", color: "red" });
  const out = matchCatalogs([a], [a, a]);
  expect(out.pairs.map((p) => p.kind)).toEqual(["review", "review"]);
  expect(decisionRows(out, {})).toHaveLength(0);
  expect(decisionRows(out, { "0:0": "accept", "0:1": "reject" })).toHaveLength(1);
  expect(() => decisionRows(out, { "0:0": "accept", "0:1": "accept" })).toThrow();
});
test("only title equality or a seller SKU is not proof, and conflicting attributes can never be confirmed", () => {
  const a = { name: "Orbit", sku: "S1", color: "Black", ean: "8694000000003" };
  expect(matchCatalogs([a], [{ title: "Orbit", sku: "S1", color: "white", ean: a.ean }]).pairs).toHaveLength(0);
  expect(matchCatalogs([{ title: "Orbit", sku: "S1" }], [{ title: "Orbit", sku: "S1" }]).pairs[0]?.kind).toBe("review");
  expect(matchCatalogs([{ SKU: "123" }], [{ SKU: "123" }]).pairs).toHaveLength(0);
});
test("placeholder manufacturer codes and duplicate global IDs cannot authorize automatic matches", () => {
  const duplicate = { title: "Aydın", brand: "E", ean: "4006381333931", color: "red" };
  expect(matchCatalogs([duplicate], [duplicate, { ...duplicate, color: "black" }]).pairs.every((p) => p.kind === "review")).toBe(
    true,
  );
  expect(
    matchCatalogs([{ title: "Aydın", brand: "E", mpn: "N/A" }], [{ title: "Aydın", brand: "E", mpn: "N/A" }]).pairs.every(
      (p) => p.kind !== "auto",
    ),
  ).toBe(true);
});
test("in-row contradictions, unspecified colors, conflicting independent codes, and malformed barcodes never auto-match", () => {
  const x = { title: "Kupa", brand: "E", mpn: "K-2", EAN: "4006381333931", color: "mavi" };
  for (const y of [
    { ...x, Renk: "mor" },
    { ...x, color: "" },
    { ...x, mpn: "Z-9" },
    { ...x, EAN: "12345678" },
  ]) {
    expect(matchCatalogs([x], [y]).pairs.every((p) => p.kind !== "auto")).toBe(true);
  }
});
test("limits fail closed rather than reporting a partial comparison", () => {
  expect(() => matchCatalogs(Array(5001).fill({ title: "a" }), [])).toThrow("catalog-limit");
  expect(() => matchCatalogs(Array(120).fill({ title: "a" }), Array(110).fill({ title: "a" }))).toThrow("catalog-limit");
});
