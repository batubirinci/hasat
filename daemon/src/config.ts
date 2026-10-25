import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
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
/** mcpKey: the MCP process signs the client roots it passes with it (rootsSig); the extension never gets it (the native host hands over token and port only). */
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
  const token = secret(join(home, "token"));
  const mcpKey = secret(join(home, "mcp.key"));
  const port = Number(env("PORT")) || DEFAULT_PORT;
  // bundled at daemon/dist/cli.mjs → repo/extension/dist
  const extensionDir = env("EXTENSION") ?? fileURLToPath(new URL("../../extension/dist", import.meta.url));
  return { home, port, token, extensionDir, mcpKey };
}

/** A 64-hex secret in file, mode 0600: created when missing or malformed, else kept. */
function secret(file: string): string {
  const read = () => (existsSync(file) ? readFileSync(file, "utf8").trim() : "");
  let value = read();
  if (!/^[a-f0-9]{64}$/.test(value)) {
    const fresh = randomBytes(32).toString("hex");
    try {
      // "wx" when there is no file yet: two processes starting at once must not end up with different secrets
      writeFileSync(file, fresh, { mode: 0o600, flag: existsSync(file) ? "w" : "wx" });
      value = fresh;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      value = read(); // the other process won the race
    }
  }
  chmodSync(file, 0o600);
  return value;
}

/** The HMAC the MCP process sends with the client roots of an export_run call (bound to its run_id and dir): only holders of mcp.key can make it. */
export const rootsSig = (key: string, client_roots: string[], run_id: string, dir: string | undefined) =>
  createHmac("sha256", key).update(JSON.stringify({ client_roots, run_id, dir })).digest("hex");

/** Whether sig is rootsSig of these roots, run_id and dir (timing-safe); without a key, or with anything malformed, never. */
export function rootsSigned(key: string | undefined, client_roots: unknown, run_id: string, dir: string | undefined, sig: unknown): client_roots is string[] {
  if (!key || !Array.isArray(client_roots) || !client_roots.every((r) => typeof r === "string") || typeof sig !== "string" || !/^[a-f0-9]{64}$/.test(sig)) return false;
  return timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(rootsSig(key, client_roots, run_id, dir), "hex"));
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
    if (tooBroad(resolve(dir))) console.error(`hasat: export_dirs in ${file} lists ${dir} — too broad: /, the home folder or a folder above it lets export_run write anywhere below it; list the folders exports belong in`);
  return { sinks: r.data.sinks, proxy: r.data.headless.proxy, exportDirs: r.data.export_dirs };
}
