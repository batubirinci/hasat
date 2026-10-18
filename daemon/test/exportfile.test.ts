import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { writeExport } from "../src/exportfile";

const rows = [{ name: "A", price: "=1+1" }, { name: "B", price: "2" }];
const dir = () => mkdtempSync(join(tmpdir(), "s61-exp-"));

describe("writeExport", () => {
  it("csv uses the guarded serialiser", () => {
    const f = writeExport(rows, "csv", join(dir(), "out.csv"));
    expect(readFileSync(f, "utf8")).toBe("﻿name,price\r\nA,'=1+1\r\nB,2");
  });
  it("jsonl and json", () => {
    const d = dir();
    expect(readFileSync(writeExport(rows, "jsonl", join(d, "a.jsonl")), "utf8")).toBe('{"name":"A","price":"=1+1"}\n{"name":"B","price":"2"}\n');
    expect(JSON.parse(readFileSync(writeExport(rows, "json", join(d, "a.json")), "utf8"))).toEqual(rows);
  });
  it("xlsx stores plain strings", () => {
    const wb = XLSX.read(readFileSync(writeExport(rows, "xlsx", join(dir(), "a.xlsx"))));
    expect(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]])).toEqual(rows);
  });
  it("refuses relative paths and creates parent folders", () => {
    expect(() => writeExport(rows, "csv", "out.csv")).toThrow(/absolute/);
    expect(writeExport(rows, "csv", join(dir(), "deep", "x", "o.csv"))).toMatch(/o\.csv$/);
  });
});
