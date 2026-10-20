import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { writeExport } from "../src/exportfile";

const rows = [{ name: "A", price: "=1+1" }, { name: "B", price: "2" }];
const dir = () => join(mkdtempSync(join(tmpdir(), "s61-exp-")), "exports");

describe("writeExport", () => {
  it("csv uses the guarded serialiser", () => {
    const f = writeExport(rows, "csv", dir(), "out.csv");
    expect(readFileSync(f, "utf8")).toBe("﻿name,price\r\nA,'=1+1\r\nB,2");
  });
  it("jsonl and json", () => {
    const d = dir();
    expect(readFileSync(writeExport(rows, "jsonl", d, "a.jsonl"), "utf8")).toBe('{"name":"A","price":"=1+1"}\n{"name":"B","price":"2"}\n');
    expect(JSON.parse(readFileSync(writeExport(rows, "json", d, "a.json"), "utf8"))).toEqual(rows);
  });
  it("xlsx stores plain strings", () => {
    const wb = XLSX.read(readFileSync(writeExport(rows, "xlsx", dir(), "a.xlsx")));
    expect(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]])).toEqual(rows);
  });
  it("xlsx stores _amount columns as numbers", () => {
    const wb = XLSX.read(readFileSync(writeExport([{ price: "$1,299.99", price_amount: "1299.99" }, { price: "", price_amount: "" }], "xlsx", dir(), "n.xlsx")));
    const ws = wb.Sheets[wb.SheetNames[0]];
    expect([ws.A2.v, ws.B2.v, ws.B2.t]).toEqual(["$1,299.99", 1299.99, "n"]);
  });
  it("only writes a plain file name with the format's extension inside the exports dir", () => {
    const d = dir();
    for (const bad of ["../x.csv", "a/b.csv", "a\\b.csv", "/etc/x.csv", "..", "x.json", ".csv.", "x..csv/"])
      expect(() => writeExport(rows, "csv", d, bad), bad).toThrow(/file name/);
    expect(writeExport(rows, "csv", d, "ok.csv")).toBe(join(d, "ok.csv"));
  });
  it("never overwrites or follows a symlink", () => {
    const d = dir();
    writeExport(rows, "csv", d, "x.csv");
    expect(() => writeExport(rows, "csv", d, "x.csv")).toThrow(/file exists/);
    const victim = join(d, "..", "victim");
    writeFileSync(victim, "original");
    symlinkSync(victim, join(d, "link.csv"));
    expect(() => writeExport(rows, "csv", d, "link.csv")).toThrow(/file exists/);
    expect(readFileSync(victim, "utf8")).toBe("original");
  });
  it("refuses an exports dir that is a symlink", () => {
    const d = dir();
    const real = mkdtempSync(join(tmpdir(), "s61-real-"));
    symlinkSync(real, d);
    expect(() => writeExport(rows, "csv", d, "x.csv")).toThrow(/symlink|directory/);
  });
});
