import { describe, expect, it } from "vitest";
import { toCSV, toJSON, toJSONL, toTSV } from "../src/core/export";

describe("export", () => {
  it("writes RFC 4180 CSV with BOM and a formula-injection guard", () => {
    const csv = toCSV(["a", "b"], [{ a: 'x,"y"', b: "=1+1" }, { a: "-5", b: "line\nbreak" }]);
    expect(csv).toBe('﻿a,b\r\n"x,""y""",\'=1+1\r\n-5,"line\nbreak"');
  });

  it("guards formula payloads that start with a sign but are not plain numbers", () => {
    const csv = toCSV(["a"], [{ a: "-2+3+cmd|' /C calc'!A0" }, { a: "-5" }, { a: "-1,5" }, { a: "+1" }]);
    expect(csv).toBe("\uFEFFa\r\n'-2+3+cmd|' /C calc'!A0\r\n-5\r\n\"-1,5\"\r\n'+1");
  });

  it("writes TSV without tabs/newlines inside cells", () => {
    expect(toTSV(["a", "b"], [{ a: "x\ty", b: "@cmd" }])).toBe("a\tb\nx y\t'@cmd");
  });

  it("writes JSON in column order and fills missing cells", () => {
    expect(JSON.parse(toJSON(["b", "a"], [{ a: "1" }]))).toEqual([{ b: "", a: "1" }]);
  });

  it("writes JSONL: one object per line, in column order", () => {
    expect(toJSONL(["b", "a"], [{ a: "1" }, { a: "2", b: "x\ny" }])).toBe('{"b":"","a":"1"}\n{"b":"x\\ny","a":"2"}\n');
  });
});
