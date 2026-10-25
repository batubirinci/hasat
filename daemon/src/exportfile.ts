import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import * as XLSX from "xlsx";
import { toCSV, toJSON, type Row, type Cell } from "@hasat/shared";

export type ExportFormat = "csv" | "json" | "jsonl" | "xlsx";

/** A write that would land outside the allowed export folders. */
export class OutsideError extends Error {}

const real = (p: string) => realpathSync.native(p); // the case and Unicode form on disk: …/Proj and …/proj, NFD and NFC compare equal
const within = (p: string, root: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);
/** /, the home folder or a folder above it: a root that broad would let an export land anywhere in the user's files. */
export function tooBroad(dir: string): boolean {
  let home = resolve(homedir());
  try {
    home = real(home);
  } catch {
    // a home that does not exist compares as written
  }
  return dir === sep || within(home, dir);
}

/** Where export_run's dir may be: export_dirs of config.json (the user's), the MCP client's roots (signed by the MCP process), and why roots may be missing. */
export type ExportAllow = { exportDirs: string[]; clientRoots: string[]; rootsNote?: string; configFile: string };

/**
 * export_run's dir as the real folder to write into, created if missing after the check — only when it is inside an allowed folder.
 * `..` and symlinks are resolved first (the nearest existing entry's native realpath: a dangling link leads nowhere and is refused), and
 * guard(p) checks a folder again right before and after each write (writeGuarded). Relative entries and client roots that are /, the home
 * folder or above it allow nothing; anything else is refused with an error that names the list and how to add a folder.
 */
export function exportDir(dir: string, allow: ExportAllow): { dir: string; guard: (p?: string) => void } {
  if (!isAbsolute(dir)) throw new Error(`dir must be an absolute folder path (got ${dir})`);
  const reals = (list: string[]) =>
    list.filter(isAbsolute).flatMap((r) => {
      try {
        return [real(r)];
      } catch {
        return []; // a listed folder that does not exist allows nothing
      }
    });
  const client = reals(allow.clientRoots);
  const broad = client.filter(tooBroad);
  const roots = [...reals(allow.exportDirs), ...client.filter((r) => !broad.includes(r))];
  const notes = [broad.length ? `the MCP client's roots ${broad.join(", ")} are too broad to allow (/, the home folder or a folder above it)` : "", allow.rootsNote ?? ""].filter(Boolean);
  const refuse = () =>
    new OutsideError(
      `dir ${dir} is not inside an allowed export folder (allowed: ${roots.join(", ") || "none"}) — add the folder to "export_dirs" (a list of absolute paths) in ${allow.configFile} and restart the daemon (hasat stop; the next call starts it)${notes.map((n) => `; ${n}`).join("")}`,
    );
  const inside = (p: string) => {
    if (!roots.some((r) => within(p, r))) throw refuse();
    return p;
  };
  const realInside = (p: string) => {
    let q: string;
    try {
      q = real(p);
    } catch {
      throw refuse(); // gone, or a link that leads nowhere
    }
    return inside(q);
  };
  let at = resolve(dir);
  const rest: string[] = [];
  for (; !lstatSync(at, { throwIfNoEntry: false }); at = dirname(at)) rest.unshift(basename(at));
  const target = inside(join(realInside(at), ...rest));
  mkdirSync(target, { recursive: true, mode: 0o700 });
  realInside(target);
  return { dir: target, guard: (p = target) => void realInside(p) };
}

/**
 * Creates file with data ("wx": never over an existing entry, a symlink included), calling guard right before and right after: a folder
 * swapped for a link that leads out is caught, and the file this call created through it is removed again (only that one: same inode).
 */
// ponytail: a swap between the first check and the open still puts one file outside until the second check removes it — Node has no openat / O_NOFOLLOW for folders
export function writeGuarded(file: string, data: string | Uint8Array, mode = 0o666, guard?: () => void): void {
  guard?.();
  const fd = openSync(file, "wx", mode);
  let made: Stats;
  try {
    writeFileSync(fd, data);
    made = fstatSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    guard?.();
  } catch (e) {
    const now = lstatSync(file, { throwIfNoEntry: false });
    if (now && now.ino === made.ino && now.dev === made.dev) unlinkSync(file);
    throw e;
  }
}

/** Writes into `dir` only: `name` is a plain file name ending in .<format>; never overwrites, never follows a symlink; guard: see writeGuarded. */
export function writeExport(rows: Row[], format: ExportFormat, dir: string, name: string, guard?: (dir: string) => void): string {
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
    writeGuarded(file, data, undefined, guard && (() => guard(root))); // O_EXCL: fails on any existing entry, a symlink included
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`file exists: ${file} — pass another file name as path`);
    throw e;
  }
  return file;
}
