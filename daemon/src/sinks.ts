import { createHmac, createSign } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { imageFileName, type Row, type SinkRef, cellText } from "@hasat/shared";
import { sinkDef, type SinkDef } from "./config";
import { OutsideError, writeExport, writeGuarded } from "./exportfile";
import { fetchBody, privateAddress, privateHost } from "./sitemap";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/**
 * One run's rows for a sink; base names the files (the recipe's name, slugged); spec = the run's stored spec (mode, start url(s)).
 * guard (export_run dir): throws when a folder no longer resolves inside the allowed ones — checked around each file written.
 */
export type SinkTarget = { runId: string; rows: Row[]; exportsDir: string; base: string; spec: { mode?: string; url?: string; urls?: string[] }; guard?: (dir: string) => void };
const BATCH = 500;
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");
export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "run";

/** A sink from config.json by name: own keys only, so "constructor" or "__proto__" is not a sink. */
export const namedSink = (named: Record<string, SinkDef> | undefined, name: string) => (named && Object.hasOwn(named, name) ? named[name] : undefined);

/** A delivery that wrote its rows but must be seen on the run (sink_errors): export_run answers its message as the result. */
export class DeliveredWithWarning extends Error {}

/** Writes the rows to one sink and says where they went. Throws on failure; the rows stay in the run either way. */
export async function deliver(def: SinkDef, t: SinkTarget): Promise<string> {
  switch (def.type) {
    case "csv":
    case "json":
    case "jsonl":
    case "xlsx":
      return writeExport(t.rows, def.type, t.exportsDir, `${t.base}-${stamp()}.${def.type}`);
    case "sqlite":
      return toSqlite(t);
    case "images_dir":
      return (await toImagesDir(def, t)).result;
    case "webhook":
      return toWebhook(def, t);
    case "postgres":
      return toPostgres(def, t);
    case "sheets":
      return toSheets(def, t);
  }
}

/** Every sink gets all rows; a failure becomes "<sink>: <error>" and never stops the other sinks. */
export async function deliverAll(named: Record<string, SinkDef>, refs: SinkRef[], t: SinkTarget): Promise<string[]> {
  const errors: string[] = [];
  for (const ref of refs) {
    const label = typeof ref === "string" ? ref : ref.type;
    try {
      const def = typeof ref === "string" ? namedSink(named, ref) : ref;
      if (!def) throw new Error(`no sink named "${label}" in ~/.hasat/config.json`);
      await deliver(def, t);
    } catch (e) {
      errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return errors;
}

/** The exports dir itself: created 0700, never a symlink. */
function exportsRoot(dir: string): string {
  const root = resolve(dir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error(`${root} must be a directory, not a symlink`);
  return root;
}

const MAX_IMAGES = 2000;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const TYPE_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/heic": "heic", // no image/svg+xml: .svg only when the bytes are an SVG document
  "image/heif": "heic",
  "image/bmp": "bmp",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
};
/** An HTML page (a sign-in or error page served in place of an image) after a BOM, whitespace, an XML declaration and comments: never saved. */
const HTML_PAGE = /^\ufeff?\s*(?:<\?xml[^>]*>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*)*<(?:!doctype\s+html|html)\b/i;
/** Markup: a body whose first character (after a BOM and whitespace) is "<" — saved only as an SVG document. */
const MARKUP = /^\ufeff?\s*</;
/** What makes an SVG run code or show HTML when the file is opened in a browser: never saved. */
const ACTIVE = /<script\b|\son[a-z]+\s*=|javascript\s*:|<foreignObject\b|http:\/\/www\.w3\.org\/1999\/xhtml|<!ENTITY\b|href\s*=\s*["']\s*&#/i;

/**
 * The image type the first bytes say, else undefined: RIFF…WEBP, PNG, JPEG, GIF, ICO, an ISO BMFF ftyp box with an avif / avis brand (AVIF)
 * or a heic / heix / heim / heis / hevc / hevx brand (HEIC) — major or compatible, so a major brand mif1 is read past — and an SVG document
 * (after an XML declaration, comments and a non-HTML DOCTYPE). A CDN's "x.png?format=webp" is WebP.
 */
export function imageExt(b: Uint8Array): string | undefined {
  const ascii = (from: number, to: number) => Buffer.from(b.subarray(from, to)).toString("latin1");
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return "gif";
  if (ascii(4, 8) === "ftyp") {
    const size = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
    const brands = [ascii(8, 12)]; // the major brand; then the minor version (4 bytes) and the compatible brands up to the box's end
    for (let i = 16; i + 4 <= Math.min(size, b.length, 256); i += 4) brands.push(ascii(i, i + 4));
    if (brands.some((x) => x === "avif" || x === "avis")) return "avif";
    if (brands.some((x) => /^he(?:i[cxms]|v[cx])$/.test(x))) return "heic";
    return undefined;
  }
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return "ico"; // after ftyp: a 256-byte ftyp box starts 00 00 01 00 too
  const head = Buffer.from(b.subarray(0, 1024)).toString("utf8");
  if (/^\ufeff?\s*(?:<\?xml[^>]*>\s*)?(?:(?:<!--(?:(?!-->)[\s\S])*-->|<!DOCTYPE(?!\s+html\b)[^>]*>)\s*)*<svg[\s>/]/i.test(head)) return "svg";
  return undefined;
}

export type ImageBudget = { concurrency: number; deadlineMs: number; maxBytes: number };
// under the MCP client's 300 s timeout, so an export_run call returns instead of being retried while it still downloads
const BUDGET: ImageBudget = { concurrency: 4, deadlineMs: 240_000, maxBytes: 2 * 1024 ** 3 };

/** Whether every start URL of the run is on a private address (local development): the rows (site data) never decide it. */
async function startIsPrivate(spec: SinkTarget["spec"]): Promise<boolean> {
  const hosts = [...new Set((spec.urls ?? (spec.url ? [spec.url] : [])).filter((u) => URL.canParse(u)).map((u) => new URL(u).hostname))];
  return hosts.length > 0 && (await Promise.all(hosts.map((h) => privateHost(h).catch(() => false)))).every(Boolean);
}

/**
 * images_dir (images runs only): downloads the url column (≤ 2000 images, ≤ 20 MB and 30 s each, 4 at a time, 240 s and 2 GB in
 * all) into a new folder <base>-images-<time> in the exports dir, named by template (default "{index}-{name}"). http(s) only;
 * a private address only when the run's own start URL is on one too (local development, like discover_urls sitemap).
 * Files are created with "wx". A failed or non-image response is skipped; the delivery fails only when no image could be saved.
 * result says it in words ("N images → <folder>"), path is the folder, count the images saved.
 */
export async function toImagesDir(def: { template?: string }, t: SinkTarget, b = BUDGET): Promise<{ result: string; path: string; count: number }> {
  if (t.spec.mode !== "images") throw new Error(`images_dir needs an images run (this is a ${t.spec.mode ?? "list"} run)`);
  const allowPrivate = await startIsPrivate(t.spec);
  const dir = join(exportsRoot(t.exportsDir), `${t.base}-images-${stamp()}`);
  t.guard?.(t.exportsDir);
  mkdirSync(dir, { mode: 0o700 }); // fails if it exists
  const guard = t.guard && (() => t.guard!(dir));
  const template = def.template ?? "{index}-{name}";
  // {index} is the row's place in the rows given (the run, or export_run's view), so a json export of them pairs with the files
  const rows = t.rows.flatMap((r, i) => (/^https?:\/\//i.test(cellText(r.url)) ? [{ r, i }] : [])).slice(0, MAX_IMAGES);
  const deadline = Date.now() + b.deadlineMs;
  let saved = 0;
  let bytes = 0;
  let skipped = 0;
  let unsafe = 0;
  let next = 0;
  const errors: string[] = [];
  const save = async ({ r, i: k }: { r: Row; i: number }) => {
    const left = deadline - Date.now();
    if (left <= 0 || bytes >= b.maxBytes) return void skipped++; // ponytail: 4 downloads in flight may overshoot maxBytes by ≤ 80 MB
    const { body, type } = await fetchBody(cellText(r.url), { allowPrivate, maxBytes: Math.min(MAX_IMAGE_BYTES, b.maxBytes - bytes), timeoutMs: Math.min(30_000, left) });
    const mime = type.split(";")[0].trim().toLowerCase();
    const ext = imageExt(body);
    // bytes that are an image are one, whatever the type says (application/octet-stream); markup only as an SVG document, an HTML page never
    const head = Buffer.from(body.subarray(0, 4096)).toString("utf8");
    const why = (what: string) => new Error(`${r.url}: not an image (${mime.startsWith("image/") ? `${what} served as ${mime}` : mime || "no content-type"})`);
    if (HTML_PAGE.test(head)) throw why("an HTML page");
    if (MARKUP.test(head) ? ext !== "svg" : !ext && !mime.startsWith("image/")) throw why("markup that is no SVG document");
    if (mime === "image/svg+xml" && ext !== "svg") throw why("bytes that are no SVG document");
    if (ext === "svg" && ACTIVE.test(body.toString("utf8"))) return void unsafe++;
    let name = imageFileName(template, r, k + 1, ext ?? TYPE_EXT[mime]); // the bytes first, then the content-type, then the URL
    if (name.endsWith(".svg") && ext !== "svg") throw why("a .svg name for bytes that are no SVG document");
    try {
      writeGuarded(join(dir, name), body, 0o600, guard);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      name = name.replace(/(\.[^.]+)$/, `-${k + 1}$1`); // a template without {index} repeats
      writeGuarded(join(dir, name), body, 0o600, guard);
    }
    bytes += body.length;
    saved++;
  };
  const worker = async () => {
    while (next < rows.length) {
      const k = next++;
      await save(rows[k]).catch((e) => {
        if (e instanceof OutsideError) throw e; // the folder now leads out of the allowed ones: stop, never write on
        errors.push(e instanceof Error ? e.message : String(e));
      });
    }
  };
  await Promise.all(Array.from({ length: b.concurrency }, worker));
  const notes = [
    errors.length && `${errors.length} failed, e.g. ${errors[0]}`,
    skipped && `${skipped} skipped: over the time or size budget`,
    unsafe && `${unsafe} skipped: an SVG with script, event handlers, javascript: links or HTML inside`,
  ].filter(Boolean);
  if (!saved && rows.length) throw new Error(`no image could be saved (${errors[0] ?? notes[0]})`);
  return { result: `${saved} images → ${dir}${notes.length ? ` (${notes.join("; ")})` : ""}`, path: dir, count: saved };
}

/** One <recipe>.db per recipe in the exports dir; each run appends (run_id, idx, data JSON, scraped_at), never twice. */
function toSqlite(t: SinkTarget): string {
  const file = join(exportsRoot(t.exportsDir), `${t.base}.db`);
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (st && !st.isFile()) throw new Error(`${file} is not a regular file`); // a symlink is refused
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE IF NOT EXISTS rows (run_id TEXT NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL, scraped_at TEXT NOT NULL, PRIMARY KEY (run_id, idx))");
    const insert = db.prepare("INSERT OR IGNORE INTO rows (run_id, idx, data, scraped_at) VALUES (?, ?, ?, ?)");
    const at = new Date().toISOString();
    db.exec("BEGIN");
    t.rows.forEach((r, i) => insert.run(t.runId, i, JSON.stringify(r), at));
    db.exec("COMMIT");
  } finally {
    db.close(); // an uncommitted transaction is rolled back
  }
  return file;
}

/**
 * POSTs {run_id, offset, total, rows} in batches of ≤500 with x-hasat-timestamp (unix seconds). With a secret:
 * x-hasat-signature: sha256=HMAC(secret, `${timestamp}.${body}`), so a receiver can refuse replays; the secret is never sent.
 */
async function toWebhook(def: { url: string; secret?: string }, t: SinkTarget): Promise<string> {
  for (let i = 0; i < Math.max(1, t.rows.length); i += BATCH) {
    const body = JSON.stringify({ run_id: t.runId, offset: i, total: t.rows.length, rows: t.rows.slice(i, i + BATCH) });
    const ts = String(Math.floor(Date.now() / 1000));
    const headers: Record<string, string> = { "content-type": "application/json", "x-hasat-timestamp": ts };
    if (def.secret) headers["x-hasat-signature"] = `sha256=${createHmac("sha256", def.secret).update(`${ts}.${body}`).digest("hex")}`;
    // no redirects: a redirect would hand the rows to another host
    const r = await fetch(def.url, { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status} at offset ${i}`);
  }
  return `${t.rows.length} rows → ${new URL(def.url).origin}`; // the origin only: a URL may carry a token
}

export type PgClient = { query(text: string, values?: unknown[]): Promise<unknown>; end(): Promise<void> };

async function pgConnect(url: string): Promise<PgClient> {
  const { Client } = await import("pg"); // loaded only when a postgres sink is used
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  await c.connect();
  return { query: (text, values) => c.query(text, values), end: () => c.end() };
}

/** Auto-creates [schema.]table (id, run_id, idx, data JSONB, scraped_at); parameterized inserts; delivering a run again adds nothing. */
export async function toPostgres(def: { url: string; table: string }, t: SinkTarget, connect: (url: string) => Promise<PgClient> = pgConnect): Promise<string> {
  const table = def.table
    .split(".")
    .map((p) => `"${p}"`) // parts are plain identifiers (config schema)
    .join(".");
  const c = await connect(def.url);
  try {
    await c.query(
      `CREATE TABLE IF NOT EXISTS ${table} (id BIGSERIAL PRIMARY KEY, run_id TEXT NOT NULL, idx INTEGER NOT NULL, data JSONB NOT NULL, scraped_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (run_id, idx))`,
    );
    for (let i = 0; i < t.rows.length; i += BATCH) {
      const batch = t.rows.slice(i, i + BATCH);
      const tuples = batch.map((_, k) => `($${3 * k + 1}, $${3 * k + 2}, $${3 * k + 3})`).join(", ");
      await c.query(`INSERT INTO ${table} (run_id, idx, data) VALUES ${tuples} ON CONFLICT (run_id, idx) DO NOTHING`, batch.flatMap((r, k) => [t.runId, i + k, JSON.stringify(r)]));
    }
  } finally {
    await c.end();
  }
  return `${t.rows.length} rows → ${def.table}`;
}

type ServiceAccount = { client_email: string; private_key: string; token_uri?: string };
const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");

/** Service-account JWT (RS256, signed with node:crypto) → OAuth access token. */
async function sheetsToken(sa: ServiceAccount): Promise<string> {
  const tokenUri = sa.token_uri ?? "https://oauth2.googleapis.com/token";
  if (!/^https?:\/\//.test(tokenUri)) throw new Error("token_uri must be http(s)");
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: sa.client_email, scope: "https://www.googleapis.com/auth/spreadsheets", aud: tokenUri, iat: now, exp: now + 3600 };
  const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify(claims))}`;
  const jwt = `${unsigned}.${b64url(createSign("RSA-SHA256").update(unsigned).sign(sa.private_key))}`;
  const r = await fetch(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await r.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (!r.ok || !body.access_token) throw new Error(`token request failed: HTTP ${r.status}${body.error ? ` ${body.error}` : ""}`);
  return body.access_token;
}

/** A Google sheet has 18,278 columns at most (A to ZZZ). */
const MAX_COLUMNS = 18_278;
const CAP = `a Google sheet has ${MAX_COLUMNS.toLocaleString("en-US")} columns at most, ZZZ`;

/** A sheet's name in A1 notation: always in single quotes, a quote in it doubled (right for every name: spaces, digits only, A1, !). */
const quoted = (name: string) => `'${name.replace(/'/g, "''")}'`;

/** The A1 letters of a 1-based column: 1 → A, 26 → Z, 27 → AA. */
const columnName = (n: number): string => (n > 26 ? columnName(Math.floor((n - 1) / 26)) : "") + String.fromCharCode(65 + ((n - 1) % 26));

/** Column names for a log line or an answer: control characters out (a name comes from a page), the first ten, then how many more. */
const listed = (names: string[]) =>
  names
    .slice(0, 10)
    .map((n) => n.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim())
    .join(", ") + (names.length > 10 ? ` and ${names.length - 10} more` : "");

/** One delivery at a time per sheet in this process: a delivery reads the header, adds to it and writes rows by it. */
const sheetTails = new Map<string, Promise<unknown>>();
function serial<T>(key: string, job: () => Promise<T>): Promise<T> {
  const run = (sheetTails.get(key) ?? Promise.resolve()).then(job, job); // after the one before, whether it worked or not
  const tail = run.catch(() => {});
  sheetTails.set(key, tail);
  void tail.then(() => sheetTails.get(key) === tail && sheetTails.delete(key));
  return run;
}

/**
 * Appends rows to a sheet (Sheets REST values:append, RAW: nothing is evaluated as a formula). The header row is written when the sheet
 * is empty; on a later run the columns this run has that the header lacks are added to its right (a renamed column is a new one: the
 * old cell and its values stay, never renamed or deleted), the sheet grows first when the grid has no room (a values update does not
 * grow it, an append does), the header is read again right before the write and again after it (another process may have taken the
 * cell: the column then goes in the next free one) and every row is written by the merged header, a name that is in the header twice
 * in its first column only. When the columns cannot be added the rows are delivered by the header the sheet
 * has and the answer and the log name the columns left out. Deliveries to one sheet run one after the other in this process.
 * Another writer (a second Hasat, a person editing row 1) cannot be locked out — the Sheets API has no lock — so row 1 is read once more
 * after the rows are in: a cell this run wrote by that no longer holds its name, or Hasat's header row of an empty sheet that landed below
 * another writer's (or below rows of data under an empty row 1), is named in the log and in a DeliveredWithWarning (the run's sink_errors;
 * export_run's result; the rows are not written again). A read-back that fails is such a warning too: not checked.
 */
export function toSheets(def: { serviceAccountFile: string; spreadsheetId: string; sheet: string }, t: SinkTarget, api = "https://sheets.googleapis.com"): Promise<string> {
  return serial(`${def.spreadsheetId}\0${def.sheet}`, () => sheetsDelivery(def, t, api));
}

async function sheetsDelivery(def: { serviceAccountFile: string; spreadsheetId: string; sheet: string }, t: SinkTarget, api: string): Promise<string> {
  const text = readFileSync(def.serviceAccountFile, "utf8");
  let sa: ServiceAccount;
  try {
    sa = JSON.parse(text) as ServiceAccount;
  } catch {
    throw new Error("service account file is not valid JSON"); // V8's parse message quotes the text: the private key
  }
  const auth = { authorization: `Bearer ${await sheetsToken(sa)}` };
  const book = `${api}/v4/spreadsheets/${def.spreadsheetId}`;
  const range = (r: string) => `${book}/values/${encodeURIComponent(`${quoted(def.sheet)}!${r}`)}`;
  const readHeader = async (): Promise<string[]> => {
    const got = await fetch(range("1:1"), { headers: auth, signal: AbortSignal.timeout(30_000) });
    if (!got.ok) throw new Error(`reading the header row failed: HTTP ${got.status}`);
    return ((await got.json()) as { values?: string[][] }).values?.[0] ?? [];
  };
  const send = (url: string, method: string, body: unknown) => fetch(url, { method, headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  /** Room for `needed` columns: the grid grows by what it lacks (spreadsheets.batchUpdate appendDimension); a sheet whose size cannot be read is tried as it is. */
  const room = async (needed: number) => {
    const meta = await fetch(`${book}?fields=${encodeURIComponent("sheets.properties")}`, { headers: auth, signal: AbortSignal.timeout(30_000) });
    if (!meta.ok) return;
    const sheets = ((await meta.json()) as { sheets?: { properties?: { sheetId?: number; title?: string; gridProperties?: { columnCount?: number } } }[] }).sheets ?? [];
    const p = sheets.find((x) => x.properties?.title === def.sheet)?.properties;
    const have = p?.gridProperties?.columnCount;
    if (p?.sheetId === undefined || have === undefined || needed <= have) return;
    const grown = await send(`${book}:batchUpdate`, "POST", { requests: [{ appendDimension: { sheetId: p.sheetId, dimension: "COLUMNS", length: needed - have } }] });
    if (!grown.ok) throw new Error(`growing the sheet failed: HTTP ${grown.status}`);
  };

  let header = await readHeader();
  const wroteHeader = !header.length; // the sheet was empty: the first row appended is Hasat's header
  const values: (string | number | boolean)[][] = []; // RAW: a number cell stays a number in the sheet
  const columns = [...new Set(t.rows.flatMap((r) => Object.keys(r)))];
  const added: string[] = [];
  let left: { names: string[]; why: string } | null = null;
  if (!header.length) {
    if (columns.length > MAX_COLUMNS) throw new Error(`the run has ${columns.length} columns, ${CAP}`);
    values.push((header = columns));
  } else
    for (let attempt = 0; attempt < 3; attempt++) {
      const missing = columns.filter((c) => !header.includes(c));
      if (!missing.length) break;
      if (header.length + missing.length > MAX_COLUMNS) {
        left = { names: missing, why: CAP };
        break;
      }
      try {
        await room(header.length + missing.length);
        // the header again, right before the write: a column another writer added meanwhile is merged, not written over
        const now = await readHeader();
        if (now.length !== header.length || now.some((c, i) => c !== header[i])) {
          header = now;
          continue;
        }
        const put = await send(`${range(`${columnName(header.length + 1)}1`)}?valueInputOption=RAW`, "PUT", { values: [missing] });
        if (!put.ok) throw new Error(`adding columns to the header failed: HTTP ${put.status}`);
      } catch (e) {
        left = { names: missing, why: e instanceof Error ? e.message : String(e) };
        break;
      }
      const fresh = await readHeader().catch(() => [...header, ...missing]); // what the sheet has now: another writer may have taken the cell
      added.push(...missing.filter((c) => fresh.includes(c)));
      header = fresh;
      if (attempt === 2 && columns.some((c) => !header.includes(c))) left = { names: columns.filter((c) => !header.includes(c)), why: "the header kept changing under it" };
    }
  // a name that is in the header twice gets the value in its first column only
  for (const r of t.rows) values.push(header.map((c, i) => (header.indexOf(c) === i ? (r[c] ?? "") : "")));
  let firstRow: number | undefined; // where the first appended row landed: the row of the API's updatedRange ('Sheet!B2'!A5:F9 → 5)
  for (let i = 0; i < values.length; i += BATCH) {
    const r = await send(`${range("A1")}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, "POST", { values: values.slice(i, i + BATCH) });
    if (!r.ok) throw new Error(`append failed: HTTP ${r.status}`);
    if (i) continue;
    const at = ((await r.json().catch(() => ({}))) as { updates?: { updatedRange?: string } }).updates?.updatedRange ?? "";
    firstRow = Number(/^\$?[A-Z]+\$?(\d+)/.exec(at.slice(at.lastIndexOf("!") + 1))?.[1]) || undefined; // the sheet's name may hold a !
  }
  const notes: string[] = [];
  // row 1 once more, now the rows are in: another writer may have changed, between our read and our write, a cell this run wrote by (its
  // first place of a name: a later copy gets no value), or created the header of an empty sheet at the same time as we did
  const landed = wroteHeader && firstRow && firstRow > 1 ? firstRow : undefined; // Hasat's header row is not row 1
  const warn: string[] = [];
  if (values.length)
    try {
      const after = await readHeader();
      const wrote = new Set(columns);
      const below = landed && !after.length; // an empty row 1 above rows of data: the API appended after them, row 1 stays empty — no other writer
      const changed = below ? [] : header.flatMap((c, i) => (wrote.has(c) && header.indexOf(c) === i && after[i] !== c ? [`column ${columnName(i + 1)} is now "${after[i] ?? ""}" (Hasat wrote "${c}")`] : []));
      const race = landed && after.length ? `another writer created the header at the same time — the header row Hasat appended is row ${landed}, a data row now` : "";
      if (changed.length || race) warn.push(`the sheet's header changed while delivering: ${[changed.length ? listed(changed) : "", race].filter(Boolean).join("; ")}`);
      if (below) warn.push(`row 1 was empty but the sheet has rows further down: the header row Hasat appended is row ${landed}, after them, and row 1 is still empty`);
    } catch (e) {
      warn.push(`row 1 could not be read back after the write (${e instanceof Error ? e.message : String(e)}): not checked for another writer${landed ? `; the header row Hasat appended is row ${landed}, not row 1` : ""}`);
    }
  if (added.length) {
    notes.push(`columns added to the header: ${listed(added)}`);
    console.error(`hasat: sheet ${def.sheet}: added to the header ${listed(added)} (columns of this run that it lacked)`);
  }
  if (left) {
    notes.push(`columns not written, the header could not take them: ${listed(left.names)} (${left.why})`);
    console.error(`hasat: sheet ${def.sheet}: ${listed(left.names)} not written (${left.why}); the rows are delivered by the sheet's header`);
  }
  if (warn.length) {
    const why = `${warn.join("; ")} — the ${t.rows.length} rows just written follow the header Hasat wrote (they are in the sheet: do not deliver them again)`;
    notes.push(why);
    console.error(`hasat: sheet ${def.sheet}: ${why}`);
  }
  const done = `${t.rows.length} rows → sheet ${def.sheet}${notes.length ? ` (${notes.join("; ")})` : ""}`;
  if (warn.length) throw new DeliveredWithWarning(done); // the run's sink_errors (recipe, schedule), export_run's result
  return done;
}

export type SinkTestResult = { ok: boolean; detail: string; status?: number };

/**
 * Safely validates and tests a sink configuration.
 * Webhook targets are strictly SSRF-guarded (private/loopback/link-local/metadata IPs blocked unless allowPrivate).
 * Never leaks secrets or private keys in returned details.
 */
export async function testSink(
  rawDef: SinkDef,
  opts?: { exportsDir?: string; allowPrivate?: boolean; fetcher?: typeof fetch },
): Promise<SinkTestResult> {
  const parsed = sinkDef.safeParse(rawDef);
  if (!parsed.success) {
    return { ok: false, detail: parsed.error.issues.map((i) => `${i.path.join(".") || "sink"}: ${i.message}`).join("; ") };
  }
  const def = parsed.data;
  const allowPrivate = opts?.allowPrivate === true;

  switch (def.type) {
    case "csv":
    case "json":
    case "jsonl":
    case "xlsx":
    case "sqlite":
    case "images_dir": {
      if (opts?.exportsDir) {
        try {
          exportsRoot(opts.exportsDir);
        } catch (e) {
          return { ok: false, detail: e instanceof Error ? e.message : String(e) };
        }
      }
      return { ok: true, detail: `${def.type} local export target ready` };
    }
    case "webhook": {
      let u: URL;
      try {
        u = new URL(def.url);
      } catch {
        return { ok: false, detail: "invalid webhook URL" };
      }
      const host = u.hostname.replace(/^\[|\]$/g, "");
      if (!allowPrivate) {
        if (host.toLowerCase() === "localhost" || host.endsWith(".localhost")) {
          return { ok: false, detail: `SSRF blocked: private host ${host} is not allowed` };
        }
        try {
          if (await privateHost(host)) {
            return { ok: false, detail: `SSRF blocked: private address for ${host} is not allowed` };
          }
        } catch {
          // If DNS lookup fails for an IP literal, check privateAddress directly
          if (privateAddress(host)) return { ok: false, detail: `SSRF blocked: private address ${host} is not allowed` };
          return { ok: false, detail: `DNS lookup failed for ${host}` };
        }
      }
      const body = JSON.stringify({ test: true, source: "hasat", timestamp: new Date().toISOString() });
      const ts = String(Math.floor(Date.now() / 1000));
      const headers: Record<string, string> = { "content-type": "application/json", "x-hasat-timestamp": ts };
      if (def.secret) headers["x-hasat-signature"] = `sha256=${createHmac("sha256", def.secret).update(`${ts}.${body}`).digest("hex")}`;
      try {
        const doFetch = opts?.fetcher ?? fetch;
        const r = await doFetch(def.url, { method: "POST", headers, body, redirect: "error", signal: AbortSignal.timeout(10_000) });
        return { ok: r.ok, status: r.status, detail: r.ok ? `HTTP ${r.status} OK` : `HTTP ${r.status}` };
      } catch (e) {
        return { ok: false, detail: e instanceof Error ? e.message : String(e) };
      }
    }
    case "sheets": {
      try {
        const st = lstatSync(def.serviceAccountFile, { throwIfNoEntry: false });
        if (!st || !st.isFile()) return { ok: false, detail: "service account file not found or not a regular file" };
        let sa: Partial<ServiceAccount>;
        try {
          sa = JSON.parse(readFileSync(def.serviceAccountFile, "utf8")) as Partial<ServiceAccount>;
        } catch {
          return { ok: false, detail: "service account file is not valid JSON" };
        }
        if (!sa.client_email || !sa.private_key) return { ok: false, detail: "service account JSON missing client_email or private_key" };
        return { ok: true, detail: `Google Sheets credentials valid (${def.sheet})` };
      } catch (e) {
        return { ok: false, detail: e instanceof Error ? e.message : String(e) };
      }
    }
    case "postgres": {
      try {
        const u = new URL(def.url);
        const host = u.hostname.replace(/^\[|\]$/g, "");
        if (!allowPrivate && host === "169.254.169.254") {
          return { ok: false, detail: "SSRF blocked: metadata address is not allowed" };
        }
        return { ok: true, detail: `Postgres target validated (${def.table})` };
      } catch {
        return { ok: false, detail: "invalid postgres connection URL" };
      }
    }
  }
}
