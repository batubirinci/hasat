import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import type { Config } from "../src/config";
import { ensureDaemon } from "../src/mcp";

/** A stand-in daemon on a free port that answers /health with body. */
async function daemonAnswering(body: unknown) {
  const s = createServer((_req, res) => res.end(JSON.stringify(body)));
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const cfg = { port: (s.address() as AddressInfo).port } as Config;
  return { cfg, close: () => new Promise((r) => s.close(r)) };
}

describe("ensureDaemon", () => {
  it("uses a running Hasat daemon", async () => {
    const d = await daemonAnswering({ ok: true, name: "hasat" });
    await expect(ensureDaemon(d.cfg)).resolves.toBeUndefined();
    await d.close();
  });

  it("stops with a clear error when an older scraper61 daemon holds the port", async () => {
    const d = await daemonAnswering({ ok: true }); // what scraper61's /health says
    await expect(ensureDaemon(d.cfg)).rejects.toThrow(new RegExp(`older scraper61 daemon is running on port ${d.cfg.port} — run \`node .+ stop\``));
    await d.close();
  });
});
