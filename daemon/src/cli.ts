#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { env, loadConfig, type Config } from "./config";
import { startDaemon } from "./daemon";
import { runMcp } from "./mcp";
import { installNative, removeLegacyNative, runNativeHost, stableNodePath, uninstallNative } from "./native";
import { registrationEnv, setup } from "./setup";

const cmd = process.argv[2];
let cfg: Config;
try {
  cfg = loadConfig();
} catch (e) {
  console.error(`hasat: ${e instanceof Error ? e.message : String(e)}`); // e.g. a failed move of ~/.scraper61: every command says so in one line
  process.exit(1);
}

if (cmd === "daemon") {
  const d = await startDaemon(cfg).catch((e: unknown) => {
    console.error(`hasat: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
  console.error(`Hasat daemon listening on http://127.0.0.1:${cfg.port}`);
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => void d.close().finally(() => process.exit(0)));
} else if (cmd === "mcp") {
  await runMcp(cfg);
} else if (cmd === "native") {
  // started by Chrome (native messaging): stdout carries only the framed reply
  process.exit((await runNativeHost(cfg, process.argv[3], process.stdin, process.stdout).catch(() => false)) ? 0 : 1);
} else if (cmd === "install-native" || cmd === "uninstall-native") {
  const o = { platform: process.platform, homeDir: homedir(), scraperHome: cfg.home, port: cfg.port, nodePath: stableNodePath(process.execPath), cliPath: fileURLToPath(import.meta.url) };
  try {
    if (cmd === "install-native") {
      for (const f of installNative(o)) console.log(f);
      // only once the new host is in place: a failed install keeps the old one working
      for (const f of removeLegacyNative(o)) console.log(`removed ${f} (the old scraper61 host)`);
      console.log(`Pinned HASAT_HOME=${cfg.home} HASAT_PORT=${cfg.port} — run install-native with the same HASAT_HOME/HASAT_PORT your daemon / MCP config uses.`);
      console.log("Done — reload the Hasat extension (chrome://extensions) and it pairs by itself.");
    } else {
      const { kept, ...r } = uninstallNative(o);
      const removed = [...r.removed, ...removeLegacyNative(o)];
      for (const f of removed) console.log(f);
      for (const f of kept) console.log(`left ${f}: it points at another install's host`);
      console.log(removed.length ? "Removed." : "Nothing to remove.");
    }
  } catch (e) {
    console.error(`hasat: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
} else if (cmd === "setup") {
  // the built cli (<repo>/daemon/dist/cli.mjs): the repo is two folders up
  const cliPath = fileURLToPath(import.meta.url);
  try {
    const o = { platform: process.platform, homeDir: homedir(), scraperHome: cfg.home, port: cfg.port, nodePath: stableNodePath(process.execPath), cliPath };
    const { lines, ok } = await setup({
      repo: resolve(dirname(cliPath), "../.."),
      homeDir: o.homeDir,
      hasatHome: cfg.home,
      nodePath: o.nodePath,
      cliPath,
      env: registrationEnv(cfg, env),
      run: (c, args) => {
        const r = spawnSync(c, args, { encoding: "utf8" });
        return { missing: (r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT", status: r.status, stderr: r.stderr };
      },
      installNative: () => [...installNative(o), ...removeLegacyNative(o).map((f) => `removed ${f} (the old scraper61 host)`)],
      now: () => new Date(),
    });
    for (const l of lines) console.log(l); // setup() never throws: every step's outcome is here, even a failed one
    if (!ok) process.exitCode = 1;
  } catch (e) {
    console.error(`hasat: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
} else if (cmd === "token") {
  console.log(cfg.token);
} else if (cmd === "stop") {
  const r = await fetch(`http://127.0.0.1:${cfg.port}/api/shutdown`, { method: "POST", headers: { authorization: `Bearer ${cfg.token}` } }).catch(() => null);
  console.error(r?.ok ? "Hasat daemon stopped" : "Hasat daemon is not running");
} else {
  console.error("usage: hasat <setup|daemon|mcp|token|stop|install-native|uninstall-native>");
  process.exit(cmd ? 1 : 0);
}
