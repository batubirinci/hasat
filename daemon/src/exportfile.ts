import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import * as XLSX from "xlsx";
import { toCSV, toJSON, type Row } from "@scraper61/shared";

export type ExportFormat = "csv" | "json" | "jsonl" | "xlsx";

export function writeExport(rows: Row[], format: ExportFormat, file: string): string {
  if (!isAbsolute(file)) throw new Error("path must be absolute");
  mkdirSync(dirname(file), { recursive: true });
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  if (format === "csv") writeFileSync(file, toCSV(columns, rows));
  else if (format === "json") writeFileSync(file, toJSON(columns, rows));
  else if (format === "jsonl") writeFileSync(file, rows.map((r) => JSON.stringify(r) + "\n").join(""));
  else {
    const ws = XLSX.utils.json_to_sheet(rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? ""]))), { header: columns });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "data");
    writeFileSync(file, XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
  }
  return file;
}
