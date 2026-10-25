import { existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import * as XLSX from "xlsx";
import { toCSV, toJSON, type Row, type Cell } from "@hasat/shared";

export type ExportFormat = "csv" | "json" | "jsonl" | "xlsx";

/**
 * export_run's dir as the real folder to write into, created if missing — only when it is inside an allowed folder (export_dirs of
 * config.json, the MCP client's roots). `..` and symlinks are resolved before the check (the nearest existing folder's realpath) and
 * once more after creating it, so a link that leads out is refused like any other folder outside the list.
 */
export function exportDir(dir: string, allowed: string[], configFile: string): string {
  if (!isAbsolute(dir)) throw new Error(`dir must be an absolute folder path (got ${dir})`);
  const roots = allowed.flatMap((r) => {
    try {
      return [realpathSync(r)];
    } catch {
      return []; // a listed folder that does not exist allows nothing
    }
  });
  const inside = (p: string) => {
    if (roots.some((r) => p === r || p.startsWith(r.endsWith(sep) ? r : r + sep))) return p;
    throw new Error(
      `dir ${dir} is not inside an allowed export folder (allowed: ${allowed.join(", ") || "none"}) — add the folder to "export_dirs" (a list of absolute paths) in ${configFile} and restart the daemon (hasat stop; the next call starts it), or use a folder the MCP client declares as a root`,
    );
  };
  let at = resolve(dir);
  const rest: string[] = [];
  for (; !existsSync(at); at = dirname(at)) rest.unshift(basename(at));
  const target = inside(join(realpathSync(at), ...rest));
  mkdirSync(target, { recursive: true, mode: 0o700 });
  return inside(realpathSync(target));
}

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
