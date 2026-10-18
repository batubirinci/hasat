#!/usr/bin/env node
import { loadConfig } from "./config";
import { startDaemon } from "./daemon";
import { runMcp } from "./mcp";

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
} else if (cmd === "token") {
  console.log(cfg.token);
} else if (cmd === "stop") {
  const r = await fetch(`http://127.0.0.1:${cfg.port}/api/shutdown`, { method: "POST", headers: { authorization: `Bearer ${cfg.token}` } }).catch(() => null);
  console.error(r?.ok ? "scraper61 daemon stopped" : "scraper61 daemon is not running");
} else {
  console.error("usage: scraper61 <daemon|mcp|token|stop>");
  process.exit(cmd ? 1 : 0);
}
