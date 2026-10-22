import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../..", import.meta.url));
export const CLI = join(root, "daemon/dist/cli.mjs");

/** A Hasat of the eval's own: its HASAT_HOME and port (never the user's ~/.hasat or 7878). The MCP server starts its daemon on the first call. */
export function isolatedHasat() {
  if (!existsSync(CLI))
    throw new Error("daemon/dist/cli.mjs is missing — npm run build first");
  const home = mkdtempSync(join(tmpdir(), "hasat-eval-"));
  const port = 19000 + Math.floor(Math.random() * 2000);
  return {
    home,
    port,
    env: { HASAT_HOME: home, HASAT_PORT: String(port) },
    async stop() {
      const token = existsSync(join(home, "token"))
        ? readFileSync(join(home, "token"), "utf8").trim()
        : "";
      await fetch(`http://127.0.0.1:${port}/api/shutdown`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      }).catch(() => {});
      await new Promise((r) => setTimeout(r, 2000)); // the daemon closes Chromium before exiting
      rmSync(home, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
