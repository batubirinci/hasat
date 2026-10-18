import type { Row } from "@scraper61/shared";

// Scraped text is untrusted: stop spreadsheets from evaluating it as a formula.
const guard = (v: string) => (/^[=+@\t\r]/.test(v) || (/^-/.test(v) && !/^-[\d.]/.test(v)) ? `'${v}` : v);
const matrix = (columns: string[], rows: Row[]) => rows.map((r) => columns.map((c) => guard(r[c] ?? "")));

export function toCSV(columns: string[], rows: Row[]): string {
  const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return "﻿" + [columns, ...matrix(columns, rows)].map((l) => l.map(esc).join(",")).join("\r\n");
}

export function toTSV(columns: string[], rows: Row[]): string {
  return [columns, ...matrix(columns, rows)].map((l) => l.map((v) => v.replace(/[\t\r\n]+/g, " ")).join("\t")).join("\n");
}

export function toJSON(columns: string[], rows: Row[]): string {
  return JSON.stringify(rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? ""]))), null, 2);
}
