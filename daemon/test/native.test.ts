import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { EXTENSION_ID, NATIVE_HOST } from "@scraper61/shared";
import { encodeMessage, installNative, readMessage, runNativeHost, uninstallNative } from "../src/native";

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
  function setup(platform: NodeJS.Platform, browsers: string[], env: NodeJS.ProcessEnv = {}) {
    const homeDir = tmp();
    const base = platform === "darwin" ? join(homeDir, "Library", "Application Support") : join(homeDir, ".config");
    for (const b of browsers) mkdirSync(join(base, b), { recursive: true });
    const scraperHome = join(homeDir, ".scraper61");
    return { base, opts: { platform, homeDir, scraperHome, nodePath: "/opt/node's bin/node", cliPath: "/repo dir/daemon/dist/cli.mjs", env } };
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
    expect(sh).not.toContain("export");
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

  it("linux: uses ~/.config and exports SCRAPER61_HOME / SCRAPER61_PORT given at install time", () => {
    const { base, opts } = setup("linux", ["chromium"], { SCRAPER61_HOME: "/h/it's", SCRAPER61_PORT: "17878", PATH: "/x" });
    const written = installNative(opts);
    expect(written).toContain(join(base, "chromium", "NativeMessagingHosts", `${NATIVE_HOST}.json`));
    const sh = readFileSync(join(opts.scraperHome, "native-host"), "utf8");
    expect(sh).toContain(`export SCRAPER61_HOME='/h/it'\\''s'\n`);
    expect(sh).toContain(`export SCRAPER61_PORT='17878'\n`);
    expect(sh).not.toContain("PATH");
  });

  it("uninstall removes our manifests and the wrapper, leaves the rest", () => {
    const { base, opts } = setup("darwin", ["Google/Chrome"]);
    const written = installNative(opts);
    const other = join(base, "Google/Chrome", "NativeMessagingHosts", "com.other.json");
    writeFileSync(other, "{}");
    expect(uninstallNative(opts).sort()).toEqual(written.sort());
    for (const p of written) expect(existsSync(p)).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect(uninstallNative(opts)).toEqual([]);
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
    const { opts } = setup("darwin", ["Google/Chrome"], { SCRAPER61_HOME: join(dir, "home") });
    // stands in for cli.mjs: reads one framed message, echoes what it was started with
    const cli = join(dir, "fake cli.mjs");
    writeFileSync(
      cli,
      `let b = Buffer.alloc(0);
process.stdin.on("data", (c) => {
  b = Buffer.concat([b, c]);
  if (b.length < 4 || b.length < 4 + b.readUInt32LE(0)) return;
  const got = JSON.parse(b.subarray(4, 4 + b.readUInt32LE(0)).toString());
  const body = Buffer.from(JSON.stringify({ args: process.argv.slice(2), home: process.env.SCRAPER61_HOME, got }));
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
