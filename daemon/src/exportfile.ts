import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import * as XLSX from "xlsx";
import { toCSV, toJSON, type Row, type Cell } from "@hasat/shared";

export type ExportFormat = "csv" | "json" | "jsonl" | "xlsx";

/** Writes into `dir` only: `name` is a plain file name ending in .<format>; never overwrites, never follows a symlink. */
export function writeExport(rows: Row[], format: ExportFormat, dir: string, name: string): string {
  const root = resolve(dir);
  const file = resolve(root, name);
  if (/[/\\]/.test(name) || name.includes("..") || !name.endsWith(`.${format}`) || dirname(file) !== root)
    throw new Error(`path must be a plain file name ending in .${format} (no folders): files are written to ${root}`);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error(`${root} must be a directory, not a symlink`);
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  let data: string | Buffer;
  if (format === "csv") data = toCSV(columns, rows);
  else if (format === "json") data = toJSON(columns, rows);
  else if (format === "jsonl") data = rows.map((r) => JSON.stringify(r) + "\n").join("");
  else {
    // typed cells stay numbers / booleans; a <price>_amount of a run from before typed cells becomes a number too, so Excel sums it
    const cell = (c: string, v: Cell = "") => (typeof v === "string" && c.endsWith("_amount") && /^\d+(?:\.\d+)?$/.test(v) ? Number(v) : (v ?? ""));
    const ws = XLSX.utils.json_to_sheet(rows.map((r) => Object.fromEntries(columns.map((c) => [c, cell(c, r[c])]))), { header: columns });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "data");
    data = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
  }
  try {
    writeFileSync(file, data, { flag: "wx" }); // O_EXCL: fails on any existing entry, a symlink included
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`file exists: ${file} — pass another file name as path`);
    throw e;
  }
  return file;
}
