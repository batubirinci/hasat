import { test, expect } from "vitest";
import { parseRoute, sectionOf, routeHash } from "../src/ui/masa/route";
test("explicit catalog match entry survives navigation", () => {
  const actual = parseRoute("#/catalog-match");
  expect(actual.page).toBe("catalog-match");
  expect(sectionOf(actual)).toBe("runs");
  expect(routeHash(actual)).toBe("#/catalog-match");
});
