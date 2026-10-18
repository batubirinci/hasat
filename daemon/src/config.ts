import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_PORT } from "@scraper61/shared";

export type Config = { home: string; port: number; token: string; extensionDir: string };

/** ~/.scraper61 (override: SCRAPER61_HOME), token file 0600, port (SCRAPER61_PORT), built extension (SCRAPER61_EXTENSION). */
export function loadConfig(): Config {
  const home = process.env.SCRAPER61_HOME ?? join(homedir(), ".scraper61");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const tokenFile = join(home, "token");
  let token = existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : "";
  if (!/^[a-f0-9]{64}$/.test(token)) {
    token = randomBytes(32).toString("hex");
    writeFileSync(tokenFile, token, { mode: 0o600 });
  }
  const port = Number(process.env.SCRAPER61_PORT) || DEFAULT_PORT;
  // bundled at daemon/dist/cli.mjs → repo/extension/dist
  const extensionDir = process.env.SCRAPER61_EXTENSION ?? fileURLToPath(new URL("../../extension/dist", import.meta.url));
  return { home, port, token, extensionDir };
}
