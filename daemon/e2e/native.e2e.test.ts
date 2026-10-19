import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { EXTENSION_ID } from "@hasat/shared";
import { encodeMessage, installNative, readMessage } from "../src/native";

// The built cli behind the installed wrapper, as Chrome would start it — in temp dirs, never the user's browser or ~/.hasat.
it("install-native wrapper + built cli answer a framed pair request with the token and port", async () => {
  const homeDir = mkdtempSync(join(tmpdir(), "s61-native-e2e-"));
  mkdirSync(join(homeDir, "Library/Application Support/Google/Chrome"), { recursive: true });
  const home = join(homeDir, ".hasat");
  const cliPath = join(process.cwd(), "daemon/dist/cli.mjs");
  const [wrapper] = installNative({ platform: "darwin", homeDir, scraperHome: home, port: 17979, nodePath: process.execPath, cliPath });
  const child = spawn(wrapper, [`chrome-extension://${EXTENSION_ID}/`], { stdio: ["pipe", "pipe", "inherit"], env: {} });
  child.stdin.end(encodeMessage({ type: "pair" }));
  const reply = await readMessage(child.stdout);
  expect(reply).toEqual({ token: readFileSync(join(home, "token"), "utf8").trim(), port: 17979 });
  expect(await new Promise((r) => child.on("exit", r))).toBe(0);
});

/** The built cli with a fake user home and none of our env vars. */
const cli = (homeDir: string, ...args: string[]) =>
  spawnSync(process.execPath, [join(process.cwd(), "daemon/dist/cli.mjs"), ...args], { env: { HOME: homeDir, PATH: process.env.PATH }, encoding: "utf8" });

it("install-native: a failed install keeps the old io.scraper61.daemon host; uninstall-native removes it", () => {
  if (process.platform !== "darwin" && process.platform !== "linux") return;
  const homeDir = mkdtempSync(join(tmpdir(), "s61-native-e2e-"));
  const hosts = join(homeDir, process.platform === "darwin" ? "Library/Application Support/Google/Chrome" : ".config/google-chrome", "NativeMessagingHosts");
  mkdirSync(hosts, { recursive: true });
  const legacy = join(hosts, "io.scraper61.daemon.json");
  writeFileSync(legacy, JSON.stringify({ name: "io.scraper61.daemon", path: join(homeDir, ".scraper61", "native-host") }));
  mkdirSync(join(homeDir, ".hasat"));
  chmodSync(join(homeDir, ".hasat"), 0o777); // installNative refuses this home
  expect(cli(homeDir, "install-native").status).toBe(1);
  expect(existsSync(legacy)).toBe(true);
  chmodSync(join(homeDir, ".hasat"), 0o700);
  expect(cli(homeDir, "uninstall-native").stdout).toContain(legacy);
  expect(existsSync(legacy)).toBe(false);
});

it("token and stop: a failed move of ~/.scraper61 is one clear line, not a stack trace", () => {
  const homeDir = mkdtempSync(join(tmpdir(), "s61-cli-e2e-"));
  mkdirSync(join(homeDir, ".scraper61"));
  writeFileSync(join(homeDir, ".scraper61", "token"), "ef".repeat(32));
  symlinkSync(join(homeDir, "nowhere"), join(homeDir, ".hasat")); // a dangling ~/.hasat: the rename fails
  for (const cmd of ["token", "stop"]) {
    const r = cli(homeDir, cmd);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr.trim()).toMatch(/^hasat: could not move .*\.scraper61 to .*\.hasat \([A-Z]+\): move it by hand, or set HASAT_HOME=.*\.scraper61$/);
  }
});
