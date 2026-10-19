import { spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { EXTENSION_ID, NATIVE_HOST } from "@hasat/shared";
import { encodeMessage, installNative, readMessage, removeLegacyNative, runNativeHost, stableNodePath, uninstallNative } from "../src/native";

const ORIGIN = `chrome-extension://${EXTENSION_ID}/`;
const cfg = { token: "ab".repeat(32), port: 17878 };
const tmp = () => mkdtempSync(join(tmpdir(), "s61-native-"));

async function host(origin: string, ...chunks: Buffer[]) {
  const input = new PassThrough();
  const output = new PassThrough();
  for (const c of chunks) input.write(c);
  input.end();
  const ok = await runNativeHost(cfg, origin, input, output);
  output.end();
  return { ok, reply: await readMessage(output) };
}

describe("native messaging framing", () => {
  it("round-trips a message split across chunks", async () => {
    const buf = encodeMessage({ type: "pair", s: "ü" });
    expect(buf.readUInt32LE(0)).toBe(buf.length - 4);
    const s = new PassThrough();
    for (const [a, b] of [[0, 2], [2, 5], [5, 9], [9, buf.length]]) s.write(buf.subarray(a, b));
    expect(await readMessage(s)).toEqual({ type: "pair", s: "ü" });
  });

  it("fails on EOF before a full message and on an oversized length", async () => {
    const s = new PassThrough();
    s.end(encodeMessage({ a: 1 }).subarray(0, 6));
    await expect(readMessage(s)).rejects.toThrow();
    const big = Buffer.alloc(4);
    big.writeUInt32LE(2 << 20);
    const t = new PassThrough();
    t.write(big);
    await expect(readMessage(t)).rejects.toThrow(/large/);
  });
});

describe("runNativeHost", () => {
  it("answers {type: pair} from our extension with the token and port", async () => {
    expect(await host(ORIGIN, encodeMessage({ type: "pair" }))).toEqual({ ok: true, reply: cfg });
  });

  it("refuses another caller without reading its message", async () => {
    expect(await host("chrome-extension://abcdefghijklmnopabcdefghijklmnop/", encodeMessage({ type: "pair" }))).toEqual({
      ok: false,
      reply: { error: "unknown caller" },
    });
  });

  it("answers garbage and other requests with an error, never the token", async () => {
    for (const msg of [Buffer.from("\x05\0\0\0nope!"), encodeMessage({ type: "token" }), encodeMessage(null)]) {
      const r = await host(ORIGIN, msg);
      expect(r.ok).toBe(false);
      expect(r.reply).toHaveProperty("error");
      expect(JSON.stringify(r.reply)).not.toContain(cfg.token);
    }
  });
});

describe("installNative / uninstallNative", () => {
  function setup(platform: NodeJS.Platform, browsers: string[], port = 7878) {
    const homeDir = tmp();
    const base = platform === "darwin" ? join(homeDir, "Library", "Application Support") : join(homeDir, ".config");
    for (const b of browsers) mkdirSync(join(base, b), { recursive: true });
    const scraperHome = join(homeDir, ".hasat");
    return { base, opts: { platform, homeDir, scraperHome, port, nodePath: "/opt/node's bin/node", cliPath: "/repo dir/daemon/dist/cli.mjs" } };
  }

  it("darwin: writes the wrapper and a manifest into each installed browser only", () => {
    const { base, opts } = setup("darwin", ["Google/Chrome", "BraveSoftware/Brave-Browser"]);
    const written = installNative(opts);
    const wrapper = join(opts.scraperHome, "native-host");
    const manifests = ["Google/Chrome", "BraveSoftware/Brave-Browser"].map((b) => join(base, b, "NativeMessagingHosts", `${NATIVE_HOST}.json`));
    expect(written.sort()).toEqual([wrapper, ...manifests].sort());
    expect(statSync(wrapper).mode & 0o777).toBe(0o755);
    const sh = readFileSync(wrapper, "utf8");
    expect(sh.startsWith("#!/bin/sh\n")).toBe(true);
    expect(sh).toContain(`exec '/opt/node'\\''s bin/node' '/repo dir/daemon/dist/cli.mjs' native "$@"`);
    // always pinned: the host must read the same home and port as the daemon, whatever env Chrome starts it with
    expect(sh).toContain(`export HASAT_HOME='${opts.scraperHome}'\n`);
    expect(sh).toContain(`export HASAT_PORT='7878'\n`);
    for (const m of manifests)
      expect(JSON.parse(readFileSync(m, "utf8"))).toEqual({
        name: NATIVE_HOST,
        description: expect.any(String),
        path: wrapper,
        type: "stdio",
        allowed_origins: [ORIGIN],
      });
    expect(existsSync(join(base, "Google/Chrome Canary"))).toBe(false);
    expect(existsSync(join(base, "Chromium"))).toBe(false);
  });

  it("linux: uses ~/.config; a relative home is pinned and written as an absolute path, the port too", () => {
    const { base, opts } = setup("linux", ["chromium"], 17878);
    const abs = join(opts.scraperHome, "it's");
    const written = installNative({ ...opts, scraperHome: relative(process.cwd(), abs) });
    const manifest = join(base, "chromium", "NativeMessagingHosts", `${NATIVE_HOST}.json`);
    expect(written).toEqual([join(abs, "native-host"), manifest]);
    expect(JSON.parse(readFileSync(manifest, "utf8")).path).toBe(join(abs, "native-host"));
    const sh = readFileSync(join(abs, "native-host"), "utf8");
    expect(sh).toContain(`export HASAT_HOME='${abs.replace(/'/g, `'\\''`)}'\n`);
    expect(sh).toContain(`export HASAT_PORT='17878'\n`);
    expect(sh).not.toContain("PATH");
  });

  it("replaces a symlink planted at the wrapper or a manifest path instead of writing through it", () => {
    const { base, opts } = setup("darwin", ["Google/Chrome"]);
    const victim = join(opts.homeDir, "victim");
    writeFileSync(victim, "precious", { mode: 0o600 });
    mkdirSync(opts.scraperHome, { mode: 0o700 });
    mkdirSync(join(base, "Google/Chrome/NativeMessagingHosts"));
    const links = [join(opts.scraperHome, "native-host"), join(base, "Google/Chrome/NativeMessagingHosts", `${NATIVE_HOST}.json`)];
    for (const l of links) symlinkSync(victim, l);
    installNative(opts);
    expect(readFileSync(victim, "utf8")).toBe("precious");
    expect(statSync(victim).mode & 0o777).toBe(0o600);
    for (const l of links) expect(lstatSync(l).isFile()).toBe(true);
  });

  it("refuses a scraper home that group or others can write", () => {
    const { opts } = setup("darwin", ["Google/Chrome"]);
    mkdirSync(opts.scraperHome);
    chmodSync(opts.scraperHome, 0o777);
    expect(() => installNative(opts)).toThrow(/writable/);
    expect(existsSync(join(opts.scraperHome, "native-host"))).toBe(false);
  });

  it("uninstall removes our manifests and the wrapper, leaves the rest", () => {
    const { base, opts } = setup("darwin", ["Google/Chrome"]);
    const written = installNative(opts);
    const other = join(base, "Google/Chrome", "NativeMessagingHosts", "com.other.json");
    writeFileSync(other, "{}");
    const r = uninstallNative(opts);
    expect(r.removed.sort()).toEqual(written.sort());
    expect(r.kept).toEqual([]);
    for (const p of written) expect(existsSync(p)).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect(uninstallNative(opts)).toEqual({ removed: [], kept: [] });
  });

  it("uninstall keeps and reports a manifest that points at another install's wrapper", () => {
    const { base, opts } = setup("darwin", ["Google/Chrome", "Chromium"]);
    const [wrapper, chrome, chromium] = installNative(opts);
    const foreign = `${JSON.stringify({ name: NATIVE_HOST, path: "/elsewhere/.hasat/native-host" })}\n`;
    writeFileSync(chromium, foreign);
    expect(chromium).toBe(join(base, "Chromium", "NativeMessagingHosts", `${NATIVE_HOST}.json`));
    expect(uninstallNative(opts)).toEqual({ removed: [chrome, wrapper], kept: [chromium] });
    expect(readFileSync(chromium, "utf8")).toBe(foreign);
    expect(existsSync(chrome)).toBe(false);
  });

  it("removeLegacyNative removes the io.scraper61.daemon manifests that point at our old or migrated wrapper, nothing else", () => {
    const { base, opts } = setup("darwin", ["Google/Chrome", "Chromium", "Microsoft Edge", "BraveSoftware/Brave-Browser"]);
    const legacy = (b: string) => join(base, b, "NativeMessagingHosts", "io.scraper61.daemon.json");
    const write = (b: string, path: string) => {
      mkdirSync(dirname(legacy(b)), { recursive: true });
      writeFileSync(legacy(b), JSON.stringify({ name: "io.scraper61.daemon", path }));
    };
    write("Google/Chrome", join(opts.homeDir, ".scraper61", "native-host")); // before the data dir moved
    write("Chromium", join(opts.homeDir, ".hasat", "native-host")); // the same wrapper after the move
    write("Microsoft Edge", "/elsewhere/.scraper61/native-host"); // another install
    write("BraveSoftware/Brave-Browser", "/custom/home/native-host"); // an explicit SCRAPER61_HOME
    expect(removeLegacyNative(opts).sort()).toEqual([legacy("Chromium"), legacy("Google/Chrome")].sort());
    expect(existsSync(legacy("Microsoft Edge"))).toBe(true);
    expect(removeLegacyNative({ ...opts, scraperHome: "/custom/home" })).toEqual([legacy("BraveSoftware/Brave-Browser")]);
    expect(removeLegacyNative(opts)).toEqual([]);
    expect(existsSync(legacy("Microsoft Edge"))).toBe(true);
  });

  it("no browser installed: says which dirs it checked", () => {
    const { base, opts } = setup("linux", []);
    expect(() => installNative(opts)).toThrow(join(base, "google-chrome"));
  });

  it("win32 is not supported yet", () => {
    const { opts } = setup("win32", []);
    expect(() => installNative(opts)).toThrow(/Windows.*paste the token/);
  });

  it("the installed wrapper runs node with the cli, `native`, the caller origin and the exported env", async () => {
    const dir = mkdtempSync(join(tmpdir(), "s61 native 'q' "));
    const { opts } = setup("darwin", ["Google/Chrome"]);
    // stands in for cli.mjs: reads one framed message, echoes what it was started with
    const cli = join(dir, "fake cli.mjs");
    writeFileSync(
      cli,
      `let b = Buffer.alloc(0);
process.stdin.on("data", (c) => {
  b = Buffer.concat([b, c]);
  if (b.length < 4 || b.length < 4 + b.readUInt32LE(0)) return;
  const got = JSON.parse(b.subarray(4, 4 + b.readUInt32LE(0)).toString());
  const body = Buffer.from(JSON.stringify({ args: process.argv.slice(2), home: process.env.HASAT_HOME, got }));
  const h = Buffer.alloc(4); h.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([h, body]), () => process.exit(0));
});`,
    );
    installNative({ ...opts, scraperHome: join(dir, "home"), nodePath: process.execPath, cliPath: cli });
    const child = spawn(join(dir, "home", "native-host"), [ORIGIN], { stdio: ["pipe", "pipe", "inherit"], env: {} });
    child.stdin.end(encodeMessage({ type: "pair" }));
    expect(await readMessage(child.stdout)).toEqual({ args: ["native", ORIGIN], home: join(dir, "home"), got: { type: "pair" } });
  });
});

describe("stableNodePath", () => {
  const has = (...ps: string[]) => (p: string) => ps.includes(p);
  const cellar = "/opt/homebrew/Cellar/node/22.9.0/bin/node";

  it("prefers Homebrew's opt link over a versioned Cellar path, then <prefix>/bin/node, else execPath", () => {
    expect(stableNodePath(cellar, has("/opt/homebrew/opt/node/bin/node", "/opt/homebrew/bin/node"))).toBe("/opt/homebrew/opt/node/bin/node");
    expect(stableNodePath(cellar, has("/opt/homebrew/bin/node"))).toBe("/opt/homebrew/bin/node");
    expect(stableNodePath(cellar, has())).toBe(cellar);
  });

  it("keeps a versioned formula on its own opt link, leaves non-Homebrew paths alone", () => {
    expect(stableNodePath("/usr/local/Cellar/node@20/20.18.0/bin/node", has("/usr/local/opt/node@20/bin/node", "/usr/local/opt/node/bin/node"))).toBe(
      "/usr/local/opt/node@20/bin/node",
    );
    expect(stableNodePath("/Users/me/.nvm/versions/node/v22.9.0/bin/node", () => true)).toBe("/Users/me/.nvm/versions/node/v22.9.0/bin/node");
  });
});
