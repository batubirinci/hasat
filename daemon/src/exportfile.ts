import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, statSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import * as XLSX from "xlsx";
import { toCSV, toJSON, type Row, type Cell } from "@hasat/shared";

export type ExportFormat = "csv" | "json" | "jsonl" | "xlsx";

/** A write that would land outside the allowed export folders. */
export class OutsideError extends Error {}

// darwin: /.nofollow/x and /System/Volumes/Data/x (a firmlink) name /x, and realpath keeps them as they are; /.vol and /.resolve reach a file by number
const ALIAS = /^\/(?:\.nofollow|System\/Volumes\/Data)(?=\/|$)/;
const BY_NUMBER = /^\/\.(?:vol|resolve)(?:\/|$)/;
const darwin = process.platform === "darwin";
/** The plain name of a path: on macOS without the /.nofollow and /System/Volumes/Data prefixes. */
const canon = (p: string) => {
  if (!darwin) return p;
  for (let prev = ""; prev !== p; ) [prev, p] = [p, p.replace(ALIAS, "") || "/"];
  return p;
};
const byNumber = (p: string) => darwin && BY_NUMBER.test(p);
/** The native realpath of a path's plain name (the case and Unicode form on disk: …/Proj and …/proj, NFD and NFC compare equal). */
const real = (p: string) => canon(realpathSync.native(canon(p)));
const realOr = (p: string) => {
  try {
    return real(p);
  } catch {
    return canon(resolve(p));
  }
};
const within = (p: string, root: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);
const id = (p: string) => {
  const st = statSync(p, { throwIfNoEntry: false });
  return st && `${st.dev}:${st.ino}`;
};

/**
 * /, a home folder (HOME and the account's own: a daemon started with another HOME still guards the real one) or a folder above one —
 * by name, by device + inode (another name of the same folder) and, on macOS, through /.nofollow, /System/Volumes/Data, /.vol and /.resolve.
 * A root that broad would let an export land anywhere in the user's files.
 */
export function tooBroad(dir: string): boolean {
  const p = canon(resolve(dir));
  if (p === sep || byNumber(p)) return true;
  const homes = [homedir()];
  try {
    homes.push(userInfo().homedir);
  } catch {
    // no account entry: HOME only
  }
  const names = new Set<string>();
  const ids = new Set<string>();
  for (const h of homes)
    for (let at = realOr(h); ; at = dirname(at)) {
      names.add(at);
      const i = id(at);
      if (i) ids.add(i);
      if (dirname(at) === at) break;
    }
  if (names.has(p)) return true;
  const i = id(p);
  return !!i && ids.has(i);
}

/**
 * The nearest part of p that exists and the names below it; undefined when nothing does — a drive that is missing ends the walk too
 * (path.win32.dirname("Z:\\") is "Z:\\").
 */
export function existingPart(p: string, path = { dirname, basename }, exists = (q: string) => !!lstatSync(q, { throwIfNoEntry: false })): { at: string; rest: string[] } | undefined {
  const rest: string[] = [];
  for (let at = p; ; at = path.dirname(at)) {
    if (exists(at)) return { at, rest };
    if (path.dirname(at) === at) return undefined;
    rest.unshift(path.basename(at));
  }
}

/**
 * Where export_run's dir may be: export_dirs of config.json (the user's), the MCP client's roots and their note (signed: the call came through
 * the MCP tools with a valid signature — only then does a refusal list the allowed folders), Hasat's own folder (never a target).
 */
export type ExportAllow = { exportDirs: string[]; clientRoots: string[]; rootsNote?: string; signed?: boolean; hasatHome?: string; configFile: string };

/**
 * export_run's dir as the real folder to write into, created if missing after the check — only when it is inside an allowed folder and
 * outside HASAT_HOME (a create-only write there could plant config.json). `..`, symlinks and macOS aliases are resolved first (the nearest
 * existing entry's native realpath: a dangling link leads nowhere and is refused), and guard(p) checks a folder again right before and after
 * each write (writeGuarded). Relative entries and roots or export_dirs that are /, a home folder or above it allow nothing.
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
  const roots = [...reals(allow.exportDirs).filter((r) => !tooBroad(r)), ...client.filter((r) => !broad.includes(r))]; // a broad export_dirs entry was warned about at start
  const hasat = allow.hasatHome && realOr(allow.hasatHome);
  const notes = [broad.length ? `the MCP client's roots ${broad.join(", ")} are too broad to allow (/, the home folder or a folder above it)` : "", allow.rootsNote ?? ""].filter(Boolean);
  const how = `add the folder to "export_dirs" (a list of absolute paths) in ${allow.signed ? allow.configFile : "config.json in HASAT_HOME"} and restart the daemon (hasat stop; the next call starts it)`;
  const refuse = () =>
    new OutsideError(
      allow.signed
        ? `dir ${dir} is not inside an allowed export folder (allowed: ${roots.join(", ") || "none"}) — ${how}${notes.map((n) => `; ${n}`).join("")}`
        : `dir ${dir} is not inside an allowed export folder — ${how}`,
    );
  const inside = (p: string) => {
    if (hasat && within(p, hasat)) throw new OutsideError(`dir ${dir} is inside HASAT_HOME, Hasat's own folder: exports never go there (without dir they go to its exports folder)`);
    if (byNumber(p) || !roots.some((r) => within(p, r))) throw refuse();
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
  const found = existingPart(canon(resolve(dir)));
  if (!found) throw refuse();
  const target = inside(join(realInside(found.at), ...found.rest));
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

/**
 * Writes into `dir` only: `name` is a plain file name ending in .<format>; never overwrites, never follows a symlink; guard: see writeGuarded.
 * header: the columns of a file with no rows (a view whose where kept none), else the rows' own.
 */
export function writeExport(rows: Row[], format: ExportFormat, dir: string, name: string, guard?: (dir: string) => void, header?: string[]): string {
  const root = resolve(dir);
  const file = resolve(root, name);
  if (/[/\\]/.test(name) || name.includes("..") || !name.endsWith(`.${format}`) || dirname(file) !== root)
    throw new Error(`path must be a plain file name ending in .${format} (no folders): files are written to ${root}`);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error(`${root} must be a directory, not a symlink`);
  const columns = rows.length ? [...new Set(rows.flatMap((r) => Object.keys(r)))] : (header ?? []);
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
