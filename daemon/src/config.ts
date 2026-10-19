import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  const read = () => (existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : "");
  let token = read();
  if (!/^[a-f0-9]{64}$/.test(token)) {
    const fresh = randomBytes(32).toString("hex");
    try {
      // "wx" when there is no file yet: two processes starting at once must not end up with different tokens
      writeFileSync(tokenFile, fresh, { mode: 0o600, flag: existsSync(tokenFile) ? "w" : "wx" });
      token = fresh;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      token = read(); // the other process won the race
    }
  }
  chmodSync(tokenFile, 0o600);
  const port = Number(process.env.SCRAPER61_PORT) || DEFAULT_PORT;
  // bundled at daemon/dist/cli.mjs → repo/extension/dist
  const extensionDir = process.env.SCRAPER61_EXTENSION ?? fileURLToPath(new URL("../../extension/dist", import.meta.url));
  return { home, port, token, extensionDir };
}
