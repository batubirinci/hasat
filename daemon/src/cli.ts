#!/usr/bin/env node
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config";
import { startDaemon } from "./daemon";
import { runMcp } from "./mcp";
import { installNative, runNativeHost, uninstallNative } from "./native";

const cmd = process.argv[2];
const cfg = loadConfig();

if (cmd === "daemon") {
  const d = await startDaemon(cfg).catch((e: unknown) => {
    console.error(`scraper61: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
  console.error(`scraper61 daemon listening on http://127.0.0.1:${cfg.port}`);
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => void d.close().finally(() => process.exit(0)));
} else if (cmd === "mcp") {
  await runMcp(cfg);
} else if (cmd === "native") {
  // started by Chrome (native messaging): stdout carries only the framed reply
  process.exit((await runNativeHost(cfg, process.argv[3], process.stdin, process.stdout).catch(() => false)) ? 0 : 1);
} else if (cmd === "install-native" || cmd === "uninstall-native") {
  const o = { platform: process.platform, homeDir: homedir(), scraperHome: cfg.home, nodePath: process.execPath, cliPath: fileURLToPath(import.meta.url), env: process.env };
  try {
    const files = cmd === "install-native" ? installNative(o) : uninstallNative(o);
    for (const f of files) console.log(f);
    console.log(cmd === "install-native" ? "Done — reload the scraper61 extension (chrome://extensions) and it pairs by itself." : files.length ? "Removed." : "Nothing to remove.");
  } catch (e) {
    console.error(`scraper61: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
} else if (cmd === "token") {
  console.log(cfg.token);
} else if (cmd === "stop") {
  const r = await fetch(`http://127.0.0.1:${cfg.port}/api/shutdown`, { method: "POST", headers: { authorization: `Bearer ${cfg.token}` } }).catch(() => null);
  console.error(r?.ok ? "scraper61 daemon stopped" : "scraper61 daemon is not running");
} else {
  console.error("usage: scraper61 <daemon|mcp|token|stop|install-native|uninstall-native>");
  process.exit(cmd ? 1 : 0);
}
