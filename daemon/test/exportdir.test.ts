import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RemoteJob, Row } from "@hasat/shared";
import { exportRun, scrape, type Deps } from "../src/api";
import { loadFileConfig, type Config } from "../src/config";
import { buildServer } from "../src/mcp";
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

describe("export_run dir: a folder of the allow-list (export_dirs in config.json, the MCP client's roots)", () => {
  const tmp = (p: string) => realpathSync(mkdtempSync(join(tmpdir(), p)));
  const json = (d: Deps, run_id: string, more: object) => exportRun(d, { run_id, format: "json", ...more }) as Promise<{ path: string }>;

  it("config.json: export_dirs is a list of absolute folders", () => {
    const home = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    writeFileSync(join(home, "config.json"), JSON.stringify({ export_dirs: ["/data/hasat"] }));
    expect(loadFileConfig(home)).toEqual({ sinks: {}, exportDirs: ["/data/hasat"] });
    writeFileSync(join(home, "config.json"), JSON.stringify({ export_dirs: ["data"] }));
    expect(() => loadFileConfig(home)).toThrow(/export_dirs\.0/);
  });

  it("allowed: writes there (a missing subfolder is created), never overwrites", async () => {
    const allowed = tmp("s61-allowed-");
    const d = deps([{ name: "A" }]);
    d.cfg.exportDirs = [allowed];
    const run_id = (await scrape(d, { mode: "details", urls: ["https://a.test/1"] })).run_id;
    const r = await json(d, run_id, { dir: join(allowed, "shots", "2026"), path: "x.json" });
    expect(r.path).toBe(join(allowed, "shots", "2026", "x.json"));
    expect(JSON.parse(readFileSync(r.path, "utf8"))).toEqual([{ name: "A" }]);
    await expect(json(d, run_id, { dir: join(allowed, "shots", "2026"), path: "x.json" })).rejects.toThrow(/file exists/);
    expect((await json(d, run_id, { dir: allowed })).path).toBe(join(allowed, `${run_id}.json`)); // the allowed folder itself
  });

  it("not allowed: refused, naming the allow-list and how to add a folder; nothing is written", async () => {
    const [allowed, other] = [tmp("s61-allowed-"), tmp("s61-other-")];
    const d = deps([{ name: "A" }]);
    const run_id = (await scrape(d, { mode: "details", urls: ["https://a.test/1"] })).run_id;
    await expect(json(d, run_id, { dir: other })).rejects.toThrow(/not inside an allowed export folder \(allowed: none\).*export_dirs.*config\.json/);
    d.cfg.exportDirs = [allowed];
    await expect(json(d, run_id, { dir: other })).rejects.toThrow(new RegExp(`allowed: ${allowed}\\)`));
    await expect(json(d, run_id, { dir: `${allowed}-sibling` })).rejects.toThrow(/not inside an allowed export folder/); // a prefix is not a parent
    await expect(json(d, run_id, { dir: "relative/dir" })).rejects.toThrow(/absolute/);
    expect(readdirSync(other)).toEqual([]);
  });

  it("`..` is resolved before the check", async () => {
    const allowed = tmp("s61-allowed-");
    const d = deps([{ name: "A" }]);
    d.cfg.exportDirs = [join(allowed, "inner")];
    mkdirSync(join(allowed, "inner"));
    const run_id = (await scrape(d, { mode: "details", urls: ["https://a.test/1"] })).run_id;
    await expect(json(d, run_id, { dir: join(allowed, "inner", "..") })).rejects.toThrow(/not inside an allowed export folder/);
    await expect(json(d, run_id, { dir: `${allowed}/inner/../../escape` })).rejects.toThrow(/not inside an allowed export folder/);
    expect((await json(d, run_id, { dir: `${allowed}/inner/a/../b` })).path).toBe(join(allowed, "inner", "b", `${run_id}.json`));
    expect(readdirSync(allowed).sort()).toEqual(["inner"]);
  });

  it("a symlink inside the allowed folder that points outside is refused; an allowed folder reached through a symlink is fine", async () => {
    const [allowed, outside] = [tmp("s61-allowed-"), tmp("s61-outside-")];
    symlinkSync(outside, join(allowed, "link"));
    const d = deps([{ name: "A" }]);
    d.cfg.exportDirs = [allowed];
    const run_id = (await scrape(d, { mode: "details", urls: ["https://a.test/1"] })).run_id;
    await expect(json(d, run_id, { dir: join(allowed, "link") })).rejects.toThrow(/not inside an allowed export folder/);
    await expect(json(d, run_id, { dir: join(allowed, "link", "sub") })).rejects.toThrow(/not inside an allowed export folder/);
    expect(readdirSync(outside)).toEqual([]);
    const alias = join(tmp("s61-alias-"), "to-allowed");
    symlinkSync(allowed, alias);
    expect((await json(d, run_id, { dir: alias })).path).toBe(join(allowed, `${run_id}.json`)); // the real folder is in the list
  });

  it("images_dir: the new folder goes inside dir, and a dir outside the list is refused before any download", async () => {
    const [allowed, other] = [tmp("s61-allowed-"), tmp("s61-other-")];
    const d = deps(images());
    d.cfg.exportDirs = [allowed];
    const run_id = await imagesRun(d);
    const r = (await exportRun(d, { run_id, format: "images_dir", template: "{index}", dir: allowed })) as { path: string; count: number };
    expect(r.path.startsWith(`${allowed}/`) && readdirSync(r.path).sort().join()).toBe("1.png,2.png,3.png");
    await expect(exportRun(d, { run_id, format: "images_dir", dir: other })).rejects.toThrow(/not inside an allowed export folder/);
    expect(readdirSync(other)).toEqual([]);
  });

  it("the MCP client's roots are allowed too; dir with a sink is refused", async () => {
    const root = tmp("s61-root-");
    const d = deps([{ name: "A" }]);
    const run_id = (await scrape(d, { mode: "details", urls: ["https://a.test/1"] })).run_id;
    expect((await json(d, run_id, { dir: root, client_roots: [root] })).path).toBe(join(root, `${run_id}.json`));
    await expect(exportRun(d, { run_id, sink: "x", dir: root, client_roots: [root] })).rejects.toThrow(/dir is for files/);
  });
});

describe("the MCP server passes the client's declared roots with export_run's dir, never the agent's", () => {
  async function daemon() {
    const bodies: Record<string, unknown>[] = [];
    const s = createServer((req, res) => {
      if (req.url === "/health") return void res.end(JSON.stringify({ ok: true, name: "hasat" }));
      let b = "";
      req.on("data", (c) => (b += c)).on("end", () => (bodies.push(JSON.parse(b)), res.end("{}")));
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    return { cfg: { port: (s.address() as AddressInfo).port, token: "t" } as Config, bodies, close: () => new Promise((r) => s.close(r)) };
  }
  const connect = async (cfg: Config, roots?: string[]) => {
    const server = buildServer(cfg);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" }, { capabilities: roots ? { roots: {} } : {} });
    if (roots) client.setRequestHandler(ListRootsRequestSchema, async () => ({ roots: roots.map((p) => ({ uri: pathToFileURL(p).href })) }));
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  };
  const run_id = "00000000-0000-4000-8000-000000000000";

  it("roots as paths when dir is given; an agent's own client_roots is dropped", async () => {
    const dd = await daemon();
    const client = await connect(dd.cfg, ["/work/project", "/data"]);
    await client.callTool({ name: "export_run", arguments: { run_id, format: "json", dir: "/work/project/out", client_roots: ["/"] } });
    expect(dd.bodies[0]).toMatchObject({ dir: "/work/project/out", client_roots: ["/work/project", "/data"] });
    await client.callTool({ name: "export_run", arguments: { run_id, format: "json", client_roots: ["/"] } });
    expect(dd.bodies[1].client_roots).toBeUndefined();
    await dd.close();
  });

  it("a client without roots gives none", async () => {
    const dd = await daemon();
    const client = await connect(dd.cfg);
    await client.callTool({ name: "export_run", arguments: { run_id, format: "json", dir: "/work/out" } });
    expect(dd.bodies[0]).toMatchObject({ dir: "/work/out", client_roots: [] });
    await dd.close();
  });
});
