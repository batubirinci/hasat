import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { DEFAULT_PORT } from "@hasat/shared";
import { tooBroad } from "./exportfile";
import { httpUrl } from "./schemas";

/** A named sink in config.json. Secrets (DB URLs, webhook secrets, key files) live only here; recipes only name the sink. */
export const sinkDef = z.union([
  z.object({ type: z.enum(["csv", "json", "jsonl", "xlsx", "sqlite"]) }).strict(),
  z.object({ type: z.literal("images_dir"), template: z.string().min(1).max(200).optional() }).strict(),
  z.object({ type: z.literal("webhook"), url: httpUrl, secret: z.string().min(1).optional() }).strict(),
  z
    .object({
      type: z.literal("postgres"),
      url: z.string().regex(/^postgres(ql)?:\/\//, "a postgres:// connection URL"),
      table: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}(\.[A-Za-z_][A-Za-z0-9_]{0,62})?$/, "[schema.]table: letters, digits and _"),
    })
    .strict(),
  z
    .object({
      type: z.literal("sheets"),
      serviceAccountFile: z.string().refine(isAbsolute, "an absolute path to the service-account JSON key"),
      spreadsheetId: z.string().regex(/^[A-Za-z0-9_-]{10,100}$/),
      sheet: z.string().min(1).max(100).default("Sheet1"),
    })
    .strict(),
]);
export type SinkDef = z.infer<typeof sinkDef>;
const proxy = z
  .object({
    server: z.string().regex(/^(https?|socks5):\/\/[^\s/]+$/, "server: http://host:port, https://host:port or socks5://host:port"),
    username: z.string().optional(),
    password: z.string().optional(),
  })
  .strict();
export type ProxyConfig = z.infer<typeof proxy>;
const fileConfig = z
  .object({
    sinks: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), sinkDef).default({}),
    headless: z.object({ proxy: proxy.optional() }).strict().default({}),
    export_dirs: z
      .array(z.string().refine(isAbsolute, "an absolute folder path"))
      .optional()
      .describe("folders export_run may write into with dir (absolute paths; their subfolders too), besides ~/.hasat/exports"),
  })
  .strict();

/** sinks and proxy come from config.json, which only the daemon reads (loadFileConfig): `token` and `stop` never fail on a bad config. */
/** mcpKey: mcp.key once read (see mcpKey()); the MCP process signs the client roots it passes with it. The extension never gets it (the native host hands over token and port only). */
export type Config = { home: string; port: number; token: string; extensionDir: string; sinks?: Record<string, SinkDef>; proxy?: ProxyConfig; exportDirs?: string[]; mcpKey?: string };

/** HASAT_<name>, else the pre-rename SCRAPER61_<name> (still read until a later release drops it); an empty value counts as unset. */
export const env = (name: string): string | undefined => process.env[`HASAT_${name}`] || process.env[`SCRAPER61_${name}`] || undefined;

/** renameSync that accepts losing the race to another process doing the same move; any other failure says what to do. */
function move(from: string, to: string, hint = ""): void {
  try {
    renameSync(from, to);
  } catch (e) {
    if (existsSync(from) || !existsSync(to)) throw new Error(`could not move ${from} to ${to} (${(e as NodeJS.ErrnoException).code ?? e}): move it by hand${hint}`);
  }
}

/** The entries of a dir; null when it is missing or not a dir. */
const ls = (dir: string): string[] | null => {
  try {
    return readdirSync(dir);
  } catch {
    return null;
  }
};

/** scraper61.db (+ WAL files) → hasat.db, the db itself last: an interrupted rename is finished by the next call. */
function renameDb(home: string): void {
  const [from, to] = [join(home, "scraper61.db"), join(home, "hasat.db")];
  if (existsSync(from) && !existsSync(to)) for (const s of ["-wal", "-shm", ""]) if (existsSync(from + s)) move(from + s, to + s);
}

/** One-time move of the default home from scraper61: ~/.scraper61 → ~/.hasat (one atomic rename; an empty ~/.hasat is replaced), then the db. */
function migrateDefaultHome(legacy: string, home: string): void {
  const [old, now] = [ls(legacy), ls(home)];
  if (old && !now?.length) {
    if (now) rmdirSync(home);
    move(legacy, home, `, or set HASAT_HOME=${legacy}`);
  } else if (old?.length) console.error(`hasat: ${legacy} and ${home} both hold data; using ${home} — merge ${legacy} into it or remove it`);
  renameDb(home);
}

/** The SQLite file: hasat.db. An explicit home that holds only a scraper61.db keeps using that; a half-renamed one is finished first. */
export function dbFile(home: string): string {
  const db = join(home, "hasat.db");
  // hasat.db's WAL files without hasat.db: the rename was interrupted, and scraper61.db must not be opened without its WAL
  if (existsSync(`${db}-wal`) || existsSync(`${db}-shm`)) renameDb(home);
  const legacy = join(home, "scraper61.db");
  return !existsSync(db) && existsSync(legacy) ? legacy : db;
}

/** ~/.hasat (override: HASAT_HOME), token file 0600, port (HASAT_PORT), built extension (HASAT_EXTENSION); see env() for the old names. */
export function loadConfig(): Config {
  const [legacy, def] = [join(homedir(), ".scraper61"), join(homedir(), ".hasat")];
  let explicit = env("HOME");
  // SCRAPER61_HOME pinned to the old default (an MCP config, the old native host): that home moves like the default
  if (!process.env.HASAT_HOME && explicit && resolve(explicit) === legacy) {
    console.error(`hasat: SCRAPER61_HOME=${explicit} is the old default home, now ${def}: using that — drop SCRAPER61_HOME (or set HASAT_HOME=${def})`);
    explicit = undefined;
  }
  const home = resolve(explicit ?? def); // absolute: install-native pins it
  if (explicit === undefined) migrateDefaultHome(legacy, home);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  try {
    chmodSync(home, 0o700); // it holds the token: the user's processes only (the native host and the headless profile run as the user)
  } catch {
    // a folder this user does not own keeps its mode
  }
  const token = secret(join(home, "token"));
  const port = Number(env("PORT")) || DEFAULT_PORT;
  // bundled at daemon/dist/cli.mjs → repo/extension/dist
  const extensionDir = env("EXTENSION") ?? fileURLToPath(new URL("../../extension/dist", import.meta.url));
  return { home, port, token, extensionDir };
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const SECRET = /^[a-f0-9]{64}$/;

/**
 * A 64-hex secret in file, mode 0600: kept when valid, else written whole — to a temp file (wx, 0600) that is linked into place when
 * there is none (two processes starting at once both read the winner's) or renamed over a malformed one, so the file is never
 * readable or half-written in between. An empty file may be another process writing it: it is read again for a moment first.
 */
// ponytail: two processes replacing the same malformed file at the same moment may each keep its own value until the next start
function secret(file: string): string {
  const read = () => {
    try {
      return readFileSync(file, "utf8").trim();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
  };
  for (let tries = 0; tries < 10; tries++) {
    const value = read();
    if (value !== undefined && SECRET.test(value)) {
      chmodSync(file, 0o600);
      return value;
    }
    if (value === "" && tries < 5) {
      pause(20);
      continue;
    }
    const temp = `${file}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(temp, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
    try {
      if (value !== undefined) renameSync(temp, file);
      else
        try {
          linkSync(temp, file); // create-if-absent, whole
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (code !== "EEXIST") renameSync(temp, file); // a file system without hard links
        }
    } finally {
      rmSync(temp, { force: true });
    }
  }
  throw new Error(`${file}: could not write a valid secret`);
}

/**
 * mcp.key (<HASAT_HOME>/mcp.key, 0600), read or created on first use — by the daemon at start and by the MCP server, never by token or
 * pairing. An unreadable one costs only the client roots (said once): undefined then.
 */
export function mcpKey(cfg: Pick<Config, "home" | "mcpKey">): string | undefined {
  if (cfg.mcpKey === undefined) {
    const file = join(cfg.home, "mcp.key");
    try {
      cfg.mcpKey = secret(file);
    } catch (e) {
      console.error(`hasat: ${file}: ${e instanceof Error ? e.message : String(e)} — the MCP client's roots are not trusted until it can be read`);
      cfg.mcpKey = "";
    }
  }
  return cfg.mcpKey || undefined;
}

/** The export_run arguments a roots signature covers, besides the roots themselves and their note. */
export type SignedArgs = { run_id: string; dir?: string; format: string; path?: string; template?: string };
const MAX_AGE = 60_000;
const SKEW = 5_000;
const mac = (key: string, roots: string[], note: string | undefined, a: SignedArgs, ts: number) =>
  createHmac("sha256", key)
    .update(JSON.stringify([roots, note ?? null, a.run_id, a.dir ?? null, a.format, a.path ?? null, a.template ?? null, ts]))
    .digest("hex");

/** What the MCP process adds to an export_run call: the client's roots and their note, signed with mcp.key for exactly these arguments at ts. */
export const signRoots = (key: string, roots: string[], note: string | undefined, a: SignedArgs, ts = Date.now()) => ({
  client_roots: roots,
  client_roots_note: note,
  client_roots_ts: ts,
  client_roots_sig: mac(key, roots, note, a, ts),
});

/**
 * The roots and note of an export_run body when the MCP process signed them for exactly these arguments (timing-safe) less than a minute
 * ago (5 s of clock skew allowed); else undefined — a caller holding only the daemon token cannot widen the allow-list or replay a signature.
 */
export function signedRoots(key: string | undefined, body: unknown, a: SignedArgs, now = Date.now()): { roots: string[]; note?: string } | undefined {
  const b = (body ?? {}) as { client_roots?: unknown; client_roots_note?: unknown; client_roots_ts?: unknown; client_roots_sig?: unknown };
  const roots = b.client_roots;
  const note = typeof b.client_roots_note === "string" ? b.client_roots_note : undefined;
  const ts = b.client_roots_ts;
  const sig = b.client_roots_sig;
  if (!key || !Array.isArray(roots) || !roots.every((r) => typeof r === "string") || (b.client_roots_note !== undefined && note === undefined)) return undefined;
  if (typeof ts !== "number" || !Number.isFinite(ts) || now - ts > MAX_AGE || ts - now > SKEW || typeof sig !== "string" || !SECRET.test(sig)) return undefined;
  return timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(mac(key, roots, note, a, ts), "hex")) ? { roots, note } : undefined;
}

/** ~/.hasat/config.json (optional, kept 0600): named sinks, the headless proxy and export_dirs. They hold secrets, so errors name keys, never values. */
export function loadFileConfig(home: string): Pick<Config, "sinks" | "proxy" | "exportDirs"> {
  const file = join(home, "config.json");
  if (!existsSync(file)) return { sinks: {} };
  chmodSync(file, 0o600);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${file}: not valid JSON`); // V8's parse message quotes the text, which may hold a secret
  }
  const r = fileConfig.safeParse(raw);
  if (!r.success) throw new Error(`${file}: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  for (const dir of r.data.export_dirs ?? [])
    if (tooBroad(dir)) console.error(`hasat: export_dirs in ${file} lists ${dir} — too broad (/, the home folder or a folder above it would let export_run write anywhere below it), so it is ignored; list the folders exports belong in`);
  return { sinks: r.data.sinks, proxy: r.data.headless.proxy, exportDirs: r.data.export_dirs };
}

const SINK_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** Validates and saves a named sink into `<home>/config.json` (mode 0600, atomic rename). Never echoes secrets in errors. */
export function saveSinkConfig(home: string, name: string, def: SinkDef): Record<string, SinkDef> {
  if (!SINK_NAME.test(name)) throw new Error("sink name must match [A-Za-z0-9_-]{1,64}");
  const parsedSink = sinkDef.parse(def);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const file = join(home, "config.json");
  let base: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) base = parsed as Record<string, unknown>;
    } catch {
      throw new Error(`${file}: not valid JSON`);
    }
  }
  const existingSinks = base.sinks && typeof base.sinks === "object" && !Array.isArray(base.sinks) ? { ...(base.sinks as Record<string, unknown>) } : {};
  existingSinks[name] = parsedSink;
  const candidate = { ...base, sinks: existingSinks };
  const checked = fileConfig.safeParse(candidate);
  if (!checked.success) throw new Error(`${file}: ${checked.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);

  const temp = `${file}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(temp, `${JSON.stringify(candidate, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  try {
    renameSync(temp, file);
    chmodSync(file, 0o600);
  } finally {
    rmSync(temp, { force: true });
  }
  return checked.data.sinks;
}
