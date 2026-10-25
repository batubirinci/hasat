import { mkdtempSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RemoteJob, Row } from "@hasat/shared";
import { exportRun, scrape, type Deps } from "../src/api";
import type { Hub, HubConn, RunEvent } from "../src/hub";
import { openStore } from "../src/store";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const server = createServer((req, res) => (req.url?.startsWith("/img/") ? res.writeHead(200, { "content-type": "image/png" }).end(PNG) : res.writeHead(404).end()));
let base = "";
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

// a fake browser whose every run answers these rows
function deps(rows: Row[], home = mkdtempSync(join(tmpdir(), "s61-exportdir-"))): Deps {
  const hub = {
    run: (_c: HubConn, _id: string, _job: RemoteJob, on: (e: RunEvent) => void) =>
      setTimeout(() => [{ type: "rows", startIdx: 0, rows } as RunEvent, { type: "done", status: "completed" } as RunEvent].forEach(on), 0),
    pick: () => undefined,
    list: () => [{ id: "c1" }],
  } as unknown as Hub;
  return { cfg: { home, port: 0, token: "t", extensionDir: "" }, store: openStore(join(home, "t.db")), hub, instance: async () => ({ id: "c1", kind: "headless" }) as HubConn };
}
const imagesRun = async (d: Deps) => (await scrape(d, { mode: "images", urls: [`${base}/p`] })).run_id;
const images = () => [1, 2, 3].map((i) => ({ url: `${base}/img/${i}.png`, page: `${base}/p` }));

describe("export_run images_dir answers the folder as data", () => {
  it("path (absolute, the folder holding the files) and count beside the unchanged result text", async () => {
    const d = deps(images());
    const r = (await exportRun(d, { run_id: await imagesRun(d), format: "images_dir", template: "{index}" })) as { result: string; path: string; count: number; rows: number };
    expect(r.result).toBe(`3 images → ${r.path}`); // the dribbble skill reads this text: it stays as it was
    expect(isAbsolute(r.path) && statSync(r.path).isDirectory()).toBe(true);
    expect(r.path.startsWith(join(d.cfg.home, "exports"))).toBe(true);
    expect(r.count).toBe(3);
    expect(r.rows).toBe(3);
    expect(readdirSync(r.path).sort()).toEqual(["1.png", "2.png", "3.png"]);
  });
});
