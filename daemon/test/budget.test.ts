import { describe, expect, it } from "vitest";
import { BUDGET, cutCell, cutRow, fit } from "../src/budget";

describe("budget", () => {
  it("cutCell: n characters and how many were left out; 0 keeps it whole", () => {
    expect(cutCell("abcdef", 4)).toBe("abcd…(+2)");
    expect(cutCell("abc", 4)).toBe("abc");
    expect(cutCell("abcdef", 0)).toBe("abcdef");
  });
  it("cutRow cuts every long cell and counts them", () => {
    const cut = { n: 0 };
    expect(cutRow({ a: "x".repeat(300), b: "short", _url: "u" }, BUDGET.cellChars, cut)).toEqual({ a: `${"x".repeat(200)}…(+100)`, b: "short", _url: "u" });
    expect(cut.n).toBe(1);
  });
  it("cutRow leaves whole the columns its keep function accepts: their cells are not cut, nor counted", () => {
    const cut = { n: 0 };
    const row = { _url: "u", _warning: "w".repeat(300), emails: "e".repeat(500), linkedin: "l".repeat(250) };
    expect(cutRow(row, 200, cut, (c) => !c.startsWith("_"))).toEqual({ _url: "u", _warning: `${"w".repeat(200)}…(+100)`, emails: "e".repeat(500), linkedin: "l".repeat(250) });
    expect(cut.n).toBe(1);
  });
  it("fit drops from the end of the longest list until the JSON fits, keeping `keep` per list", () => {
    const o = { a: ["1".repeat(50), "2".repeat(50), "3".repeat(50)], b: ["4"], tag: "x" };
    expect(fit(o, ["a", "b"], 100)).toEqual({ a: 2, b: 0 });
    expect(JSON.stringify(o).length).toBeLessThanOrEqual(100);
    expect(o.a).toEqual(["1".repeat(50)]);
    const one = { rows: ["y".repeat(500)] };
    expect(fit(one, ["rows"], 100, 1)).toEqual({ rows: 0 }); // a page always advances
    const exact = { l: ["aaaa", "bbbb"] };
    fit(exact, ["l"], JSON.stringify({ l: ["aaaa"] }).length);
    expect(exact.l).toEqual(["aaaa"]);
    const empty = { l: ["aaaa"] };
    fit(empty, ["l"], JSON.stringify({ l: [] }).length);
    expect(empty.l).toEqual([]);
    expect(fit({ l: ["z".repeat(100)] }, ["l"], 0)).toEqual({ l: 0 }); // 0 = no budget
  });
});
