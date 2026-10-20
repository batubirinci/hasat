import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Writable } from "node:stream";
import { EXTENSION_ID, NATIVE_HOST } from "@hasat/shared";
import type { Config } from "./config";

// Chrome native messaging: Chrome starts `path` from the manifest with the caller's origin as the first argument and talks
// over stdin/stdout, each message a 4-byte little-endian length + UTF-8 JSON. Anything else on stdout breaks the channel.
const ORIGIN = `chrome-extension://${EXTENSION_ID}/`;
const MAX = 1 << 20;

export function encodeMessage(obj: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(obj), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
}

/** Reads exactly one framed message; EOF before it is complete, an oversized length or bad JSON throw. */
export async function readMessage(input: AsyncIterable<Buffer>): Promise<unknown> {
  let buf = Buffer.alloc(0);
  for await (const c of input) {
    buf = Buffer.concat([buf, c]);
    if (buf.length < 4) continue;
    const n = buf.readUInt32LE(0);
    if (n > MAX) throw new Error("native message too large");
    if (buf.length >= 4 + n) return JSON.parse(buf.subarray(4, 4 + n).toString("utf8"));
  }
  throw new Error("input ended before a full native message");
}

/** One request, one reply: {type: "pair"} from our extension gets the token and port. True when it paired. */
export async function runNativeHost(cfg: Pick<Config, "token" | "port">, origin: string | undefined, input: AsyncIterable<Buffer>, output: Writable): Promise<boolean> {
  let reply: object = { error: "unknown caller" };
  if (origin === ORIGIN) {
    const m = await readMessage(input).catch(() => null);
    reply = (m as { type?: unknown } | null)?.type === "pair" ? { token: cfg.token, port: cfg.port } : { error: 'expected {"type":"pair"}' };
  }
  await new Promise<void>((res, rej) => output.write(encodeMessage(reply), (e) => (e ? rej(e) : res())));
  return "token" in reply;
}

export type NativeOpts = { platform: NodeJS.Platform; homeDir: string; scraperHome: string; port: number; nodePath: string; cliPath: string };

/** Homebrew's Cellar path changes with every Node upgrade; its opt link (or <prefix>/bin/node) does not. */
export function stableNodePath(execPath: string, exists: (p: string) => boolean = existsSync): string {
  const m = /^(.*)\/Cellar\/([^/]+)\//.exec(execPath);
  if (!m) return execPath;
  return [`${m[1]}/opt/${m[2]}/bin/node`, `${m[1]}/bin/node`].find(exists) ?? execPath;
}

// A browser counts as installed when its user data dir exists; the manifest goes into <dir>/NativeMessagingHosts.
const BROWSERS: Partial<Record<NodeJS.Platform, [string[], string[]]>> = {
  darwin: [
    ["Library", "Application Support"],
    ["Google/Chrome", "Google/Chrome Beta", "Google/Chrome Canary", "Chromium", "BraveSoftware/Brave-Browser", "Microsoft Edge"],
  ],
  linux: [[".config"], ["google-chrome", "google-chrome-beta", "chromium", "BraveSoftware/Brave-Browser", "microsoft-edge"]],
};

function browserDirs(o: NativeOpts): string[] {
  // ponytail: Windows registers the manifest under HKCU\Software\Google\Chrome\NativeMessagingHosts (a registry key), not a dir
  if (o.platform === "win32") throw new Error("install-native is not supported on Windows yet — paste the token in the Hasat masası (Bağlantılar).");
  const b = BROWSERS[o.platform];
  if (!b) throw new Error(`install-native does not support ${o.platform} — paste the token in the Hasat masası (Bağlantılar).`);
  return b[1].map((d) => join(o.homeDir, ...b[0], d));
}

const manifestPath = (dir: string, host = NATIVE_HOST) => join(dir, "NativeMessagingHosts", `${host}.json`);
const wrapperPath = (o: NativeOpts) => join(resolve(o.scraperHome), "native-host"); // Chrome needs an absolute manifest `path`
/** The `path` a host manifest points at; undefined when it is not readable JSON. */
const manifestTarget = (f: string): unknown => {
  try {
    return (JSON.parse(readFileSync(f, "utf8")) as { path?: unknown }).path;
  } catch {
    return undefined;
  }
};
const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

// A new file in the same dir, renamed over the target: rename replaces a planted symlink instead of writing through it.
function writeNew(file: string, data: string, mode: number): void {
  const tmp = join(dirname(file), `.${NATIVE_HOST}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, data, { flag: "wx", mode });
    chmodSync(tmp, mode);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Registers the native host for every installed Chromium browser of this user. Returns the files written. */
export function installNative(o: NativeOpts): string[] {
  const all = browserDirs(o);
  const dirs = all.filter((d) => existsSync(d));
  if (!dirs.length) throw new Error(`no supported browser found; checked:\n  ${all.join("\n  ")}`);
  // Chrome cannot pass arguments from the manifest, so a wrapper pins node, the cli and the daemon's home and port
  const wrapper = wrapperPath(o);
  const home = dirname(wrapper);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const st = statSync(home);
  if (st.uid !== process.getuid?.() || st.mode & 0o022) throw new Error(`${home} must be owned by you and not writable by group or others (chmod 700 it)`);
  const env = `export HASAT_HOME=${sq(home)}\nexport HASAT_PORT=${sq(String(o.port))}\n`;
  writeNew(wrapper, `#!/bin/sh\n${env}exec ${sq(o.nodePath)} ${sq(o.cliPath)} native "$@"\n`, 0o755);
  const manifest = { name: NATIVE_HOST, description: "Hasat daemon pairing", path: wrapper, type: "stdio", allowed_origins: [ORIGIN] };
  const written = dirs.map((d) => {
    mkdirSync(join(d, "NativeMessagingHosts"), { recursive: true });
    writeNew(manifestPath(d), `${JSON.stringify(manifest, null, 2)}\n`, 0o644);
    return manifestPath(d);
  });
  return [wrapper, ...written];
}

/** Removes the manifests that point at this install's wrapper, and the wrapper; `kept` = our host name registered by another install. */
export function uninstallNative(o: NativeOpts): { removed: string[]; kept: string[] } {
  const wrapper = wrapperPath(o);
  const manifests = browserDirs(o)
    .map((d) => manifestPath(d))
    .filter((f) => existsSync(f));
  const removed = [...manifests.filter((f) => manifestTarget(f) === wrapper), ...(existsSync(wrapper) ? [wrapper] : [])];
  for (const f of removed) rmSync(f);
  return { removed, kept: manifests.filter((f) => !removed.includes(f)) };
}

/**
 * Removes the pre-rename host (io.scraper61.daemon) of this install: its manifests whose `path` is our wrapper before the
 * data dir moved (~/.scraper61/native-host), after it (~/.hasat/native-host) or in an explicit home. Returns the files removed.
 */
export function removeLegacyNative(o: NativeOpts): string[] {
  const ours = [wrapperPath(o), join(o.homeDir, ".scraper61", "native-host"), join(o.homeDir, ".hasat", "native-host")];
  const removed = browserDirs(o)
    .map((d) => manifestPath(d, "io.scraper61.daemon"))
    .filter((f) => ours.includes(manifestTarget(f) as string));
  for (const f of removed) rmSync(f);
  return removed;
}
