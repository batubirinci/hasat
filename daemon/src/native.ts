import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { EXTENSION_ID, NATIVE_HOST } from "@scraper61/shared";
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

export type NativeOpts = { platform: NodeJS.Platform; homeDir: string; scraperHome: string; nodePath: string; cliPath: string; env: NodeJS.ProcessEnv };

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
  if (o.platform === "win32") throw new Error("install-native is not supported on Windows yet — paste the token in the side panel (DAEMON).");
  const b = BROWSERS[o.platform];
  if (!b) throw new Error(`install-native does not support ${o.platform} — paste the token in the side panel (DAEMON).`);
  return b[1].map((d) => join(o.homeDir, ...b[0], d));
}

const manifestPath = (dir: string) => join(dir, "NativeMessagingHosts", `${NATIVE_HOST}.json`);
const wrapperPath = (o: NativeOpts) => join(o.scraperHome, "native-host");
const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Registers the native host for every installed Chromium browser of this user. Returns the files written. */
export function installNative(o: NativeOpts): string[] {
  const all = browserDirs(o);
  const dirs = all.filter((d) => existsSync(d));
  if (!dirs.length) throw new Error(`no supported browser found; checked:\n  ${all.join("\n  ")}`);
  // Chrome cannot pass arguments from the manifest, so a wrapper pins node, the cli and the daemon's env overrides
  const wrapper = wrapperPath(o);
  const env = (["SCRAPER61_HOME", "SCRAPER61_PORT"] as const).filter((k) => o.env[k]).map((k) => `export ${k}=${sq(o.env[k]!)}\n`);
  mkdirSync(o.scraperHome, { recursive: true, mode: 0o700 });
  writeFileSync(wrapper, `#!/bin/sh\n${env.join("")}exec ${sq(o.nodePath)} ${sq(o.cliPath)} native "$@"\n`, { mode: 0o755 });
  chmodSync(wrapper, 0o755);
  const manifest = { name: NATIVE_HOST, description: "scraper61 daemon pairing", path: wrapper, type: "stdio", allowed_origins: [ORIGIN] };
  const written = dirs.map((d) => {
    mkdirSync(join(d, "NativeMessagingHosts"), { recursive: true });
    writeFileSync(manifestPath(d), `${JSON.stringify(manifest, null, 2)}\n`);
    return manifestPath(d);
  });
  return [wrapper, ...written];
}

/** Removes our manifests and the wrapper. Returns the files removed. */
export function uninstallNative(o: NativeOpts): string[] {
  const files = [...browserDirs(o).map(manifestPath), wrapperPath(o)].filter((f) => existsSync(f));
  for (const f of files) rmSync(f);
  return files;
}
