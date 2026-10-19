#!/usr/bin/env node
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { loadConfig, type Config } from "./config";
import { startDaemon } from "./daemon";
import { runMcp } from "./mcp";
import { installNative, removeLegacyNative, runNativeHost, stableNodePath, uninstallNative } from "./native";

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
} else if (cmd === "token") {
  console.log(cfg.token);
} else if (cmd === "stop") {
  const r = await fetch(`http://127.0.0.1:${cfg.port}/api/shutdown`, { method: "POST", headers: { authorization: `Bearer ${cfg.token}` } }).catch(() => null);
  console.error(r?.ok ? "Hasat daemon stopped" : "Hasat daemon is not running");
} else {
  console.error("usage: hasat <daemon|mcp|token|stop|install-native|uninstall-native>");
  process.exit(cmd ? 1 : 0);
}
