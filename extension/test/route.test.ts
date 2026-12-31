import { describe, expect, it } from "vitest";
import { fromTablePage, parseRoute, routeHash, sectionOf, type Route } from "../src/ui/masa/route";

const UUID = "0b6f1c2e-8d4a-4c3b-9e1f-2a3b4c5d6e7f";

describe("masa routing", () => {
  it("reads every page from the hash and writes it back the same", () => {
    const routes: [string, Route][] = [
      ["#/runs", { page: "runs" }],
      ["#/runs/panel/12", { page: "run", source: "panel", id: 12 }],
      [`#/runs/daemon/${UUID}`, { page: "run", source: "daemon", id: UUID }],
      ["#/recipes", { page: "recipes" }],
      ["#/workspace", { page: "workspace" }],
      ["#/recipes/rcp_8f2-x", { page: "recipe", id: "rcp_8f2-x" }],
      ["#/connections", { page: "connections" }],
      ["#/settings", { page: "settings" }],
    ];
    for (const [hash, route] of routes) {
      expect(parseRoute(hash), hash).toEqual(route);
      expect(routeHash(route)).toBe(hash);
    }
  });
  it("anything unknown or malformed is the runs list", () => {
    for (const hash of ["", "#", "#/", "#/nope", "#/runs/panel/0", "#/runs/panel/-1", "#/runs/panel/1.5", "#/runs/panel/12/x", "#/runs/daemon/not-a-uuid", "#/recipes/a%2Fb", "#/recipes/x/y", "#/settings/x", "#/workspace/x"])
      expect(parseRoute(hash), hash).toEqual({ page: "runs" });
  });
  it("a run lights up Çalıştırmalar in the nav, a recipe Tarifler", () => {
    expect(sectionOf({ page: "run", source: "panel", id: 1 })).toBe("runs");
    expect(sectionOf({ page: "recipe", id: "r" })).toBe("recipes");
    expect(sectionOf({ page: "connections" })).toBe("connections");
    expect(sectionOf({ page: "workspace" })).toBe("workspace");
  });
  it("table.html?id=N goes to that run in the masa; without a usable id to the runs list", () => {
    expect(fromTablePage("?id=7")).toBe("masa.html#/runs/panel/7");
    expect(fromTablePage("")).toBe("masa.html#/runs");
    expect(fromTablePage("?id=abc")).toBe("masa.html#/runs");
    expect(fromTablePage("?id=0")).toBe("masa.html#/runs");
  });
});
