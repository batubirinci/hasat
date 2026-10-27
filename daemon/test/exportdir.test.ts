import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RemoteJob, Row } from "@hasat/shared";
import { exportRun, scrape, type Deps } from "../src/api";
import { loadConfig, loadFileConfig, mcpKey, signedRoots, signRoots, type Config } from "../src/config";
import { exportDir, writeExport } from "../src/exportfile";
import { toImagesDir } from "../src/sinks";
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
  return { cfg: { home, port: 0, token: "t", extensionDir: "", mcpKey: KEY }, store: openStore(join(home, "t.db")), hub, instance: async () => ({ id: "c1", kind: "headless" }) as HubConn };
}
const KEY = "ab".repeat(32);
/** client_roots as the MCP process sends them: signed with mcp.key over run_id and dir. */
/** An export_run body as the MCP process sends it: roots signed with mcp.key for exactly this call (format json unless more says). */
const signed = (run_id: string, dir: string, roots: string[], key = KEY, more: { format?: string; path?: string; template?: string; note?: string } = {}) => {
  const { note, ...args } = more;
  return { dir, ...args, ...signRoots(key, roots, note, { run_id, dir, format: "json", ...args }) };
};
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
    await expect(json(d, run_id, signed(run_id, other, []))).rejects.toThrow(/not inside an allowed export folder \(allowed: none\).*export_dirs.*config\.json/);
    d.cfg.exportDirs = [allowed];
    await expect(json(d, run_id, signed(run_id, other, []))).rejects.toThrow(new RegExp(`allowed: ${allowed}\\)`));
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

  it("the MCP client's roots are allowed too when the MCP process signed them; dir with a sink is refused", async () => {
    const root = tmp("s61-root-");
    const d = deps([{ name: "A" }]);
    const run_id = (await scrape(d, { mode: "details", urls: ["https://a.test/1"] })).run_id;
    expect((await json(d, run_id, signed(run_id, root, [root]))).path).toBe(join(root, `${run_id}.json`));
    await expect(exportRun(d, { run_id, sink: "x", ...signed(run_id, root, [root]) })).rejects.toThrow(/dir is for files/);
  });

  it("anyone with only the daemon token cannot widen the list: unsigned, badly signed or re-used roots are ignored", async () => {
    const [root, other] = [tmp("s61-root-"), tmp("s61-other-")];
    const d = deps([{ name: "A" }]);
    const run_id = (await scrape(d, { mode: "details", urls: ["https://a.test/1"] })).run_id;
    const run2 = (await scrape(d, { mode: "details", urls: ["https://a.test/2"] })).run_id;
    for (const body of [
      { dir: root, client_roots: [root] }, // no signature (what the HTTP body alone gives)
      { dir: root, client_roots: [root], client_roots_sig: "00".repeat(32) },
      { dir: root, client_roots: [root], client_roots_sig: "not hex" },
      signed(run_id, root, [root], "cd".repeat(32)), // another key
      { ...signed(run2, root, [root]) }, // signed for another run
      { ...signed(run_id, other, [root]), dir: root }, // signed for another dir
      { ...signed(run_id, root, [other]), client_roots: [root] }, // other roots
    ])
      await expect(json(d, run_id, body), JSON.stringify(body)).rejects.toThrow(/not inside an allowed export folder/);
    d.cfg.mcpKey = undefined; // a daemon without the key trusts no roots
    await expect(json(d, run_id, signed(run_id, root, [root]))).rejects.toThrow(/not inside an allowed export folder/);
    expect(readdirSync(root)).toEqual([]);
  });

  it("relative entries in either list allow nothing", async () => {
    const d = deps([{ name: "A" }]);
    const run_id = (await scrape(d, { mode: "details", urls: ["https://a.test/1"] })).run_id;
    const rel = relative(process.cwd(), tmp("s61-rel-"));
    d.cfg.exportDirs = [rel];
    await expect(json(d, run_id, signed(run_id, resolve(rel), []))).rejects.toThrow(/allowed: none/);
    await expect(json(d, run_id, signed(run_id, resolve(rel), [rel]))).rejects.toThrow(/allowed: none/);
  });

  it("macOS: the case and Unicode form on disk count, not the spelling (skipped on a file system that tells them apart)", async ({ skip }) => {
    const base = tmp("s61-case-");
    mkdirSync(join(base, "Proj"));
    mkdirSync(join(base, "caf\u00e9")); // NFC on disk
    if (!existsSync(join(base, "PROJ")) || !existsSync(join(base, "cafe\u0301"))) return skip();
    const d = deps([{ name: "A" }]);
    const run_id = (await scrape(d, { mode: "details", urls: ["https://a.test/1"] })).run_id;
    d.cfg.exportDirs = [join(base, "proj"), join(base, "cafe\u0301")]; // NFD
    expect((await json(d, run_id, { dir: join(base, "PROJ", "out") })).path).toBe(join(base, "Proj", "out", `${run_id}.json`));
    expect((await json(d, run_id, { dir: join(base, "caf\u00e9") })).path).toBe(join(base, "caf\u00e9", `${run_id}.json`));
  });

  it("roots and export_dirs that are /, the home folder or above it allow nothing: roots with a note, export_dirs with a warning at start", async () => {
    const home = tmp("s61-home-");
    const was = process.env.HOME;
    process.env.HOME = home;
    try {
      const d = deps([{ name: "A" }]);
      const run_id = (await scrape(d, { mode: "details", urls: ["https://a.test/1"] })).run_id;
      for (const root of ["/", home, dirname(home)])
        await expect(json(d, run_id, signed(run_id, join(home, "out"), [root])), root).rejects.toThrow(/too broad to allow/);
      expect(existsSync(join(home, "out"))).toBe(false);
      mkdirSync(join(home, "proj"));
      expect((await json(d, run_id, signed(run_id, join(home, "proj"), [join(home, "proj")]))).path).toBe(join(home, "proj", `${run_id}.json`)); // a folder inside home is fine
      d.cfg.exportDirs = [home];
      await expect(json(d, run_id, { dir: join(home, "out") })).rejects.toThrow(/not inside an allowed export folder/); // ignored, warned at start
      expect(existsSync(join(home, "out"))).toBe(false);
      const cfgHome = mkdtempSync(join(tmpdir(), "s61-cfg-"));
      writeFileSync(join(cfgHome, "config.json"), JSON.stringify({ export_dirs: ["/", home, join(home, "proj")] }));
      const warn = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(loadFileConfig(cfgHome).exportDirs).toEqual(["/", home, join(home, "proj")]);
      expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/export_dirs.* \/ .*too broad.*ignored/), expect.stringMatching(new RegExp(`export_dirs.* ${home} .*too broad.*ignored`))]);
      warn.mockRestore();
    } finally {
      process.env.HOME = was;
    }
  });

  it("a dangling symlink in dir is refused like any folder outside, not with a raw ENOENT", async () => {
    const allowed = tmp("s61-allowed-");
    symlinkSync(join(allowed, "..", "nowhere-" + Date.now()), join(allowed, "dangling"));
    const d = deps([{ name: "A" }]);
    d.cfg.exportDirs = [allowed];
    const run_id = (await scrape(d, { mode: "details", urls: ["https://a.test/1"] })).run_id;
    await expect(json(d, run_id, { dir: join(allowed, "dangling") })).rejects.toThrow(/not inside an allowed export folder/);
    await expect(json(d, run_id, { dir: join(allowed, "dangling", "sub") })).rejects.toThrow(/not inside an allowed export folder/);
  });

  it("when the MCP client's roots were unavailable the error says so", async () => {
    const other = tmp("s61-other-");
    const d = deps([{ name: "A" }]);
    const run_id = (await scrape(d, { mode: "details", urls: ["https://a.test/1"] })).run_id;
    const e = await json(d, run_id, signed(run_id, other, [], KEY, { note: "the MCP client's roots were unavailable (timed out)" })).catch((x: Error) => x.message);
    expect(e).toMatch(/not inside an allowed export folder.*the MCP client's roots were unavailable \(timed out\)/);
  });
});

describe("export folder swapped for a link while writing", () => {
  const tmp = (p: string) => realpathSync(mkdtempSync(join(tmpdir(), p)));
  /** dir becomes a symlink to outside (the real folder moves aside). */
  const swap = (dir: string, outside: string) => (renameSync(dir, `${dir}.moved`), symlinkSync(outside, dir));

  it("a swap before a write is caught before the file is created", () => {
    const [allowed, outside] = [tmp("s61-allowed-"), tmp("s61-outside-")];
    const out = exportDir(join(allowed, "x"), { exportDirs: [allowed], clientRoots: [], configFile: "c" });
    swap(out.dir, outside);
    expect(() => writeExport([{ a: 1 }], "json", out.dir, "a.json", out.guard)).toThrow(/not inside an allowed export folder|not a symlink/);
    expect(readdirSync(outside)).toEqual([]);
  });

  it("a swap right after the check: the file that landed outside is removed again (only the one this write created)", () => {
    const [allowed, outside] = [tmp("s61-allowed-"), tmp("s61-outside-")];
    writeFileSync(join(outside, "keep.json"), "theirs");
    const out = exportDir(join(allowed, "x"), { exportDirs: [allowed], clientRoots: [], configFile: "c" });
    let n = 0;
    const racing = (p: string) => (out.guard(p), ++n === 1 && swap(out.dir, outside)); // passes, then the folder is swapped
    expect(() => writeExport([{ a: 1 }], "json", out.dir, "a.json", racing)).toThrow(/not inside an allowed export folder/);
    expect(readdirSync(outside)).toEqual(["keep.json"]);
    expect(readFileSync(join(outside, "keep.json"), "utf8")).toBe("theirs");
  });

  it("images_dir checks before and after each file: a swap between files stops the download, nothing lands outside", async () => {
    const [allowed, outside] = [tmp("s61-allowed-"), tmp("s61-outside-")];
    const out = exportDir(allowed, { exportDirs: [allowed], clientRoots: [], configFile: "c" });
    let n = 0;
    let folder = "";
    const racing = (p: string) => {
      out.guard(p);
      folder = p;
      if (++n === 3) swap(p, outside); // calls: the export folder, file 1 before, file 1 after — then the swap, before file 2
    };
    const t = { runId: "r", rows: images(), exportsDir: out.dir, base: "run", spec: { mode: "images", urls: [`${base}/p`] }, guard: racing };
    await expect(toImagesDir({ template: "{index}" }, t, { concurrency: 1, deadlineMs: 60_000, maxBytes: 1e9 })).rejects.toThrow(/not inside an allowed export folder/);
    expect(readdirSync(outside)).toEqual([]);
    expect(readdirSync(`${folder}.moved`)).toEqual(["1.png"]);
  });
});

describe("the MCP server passes the client's declared roots with export_run's dir, signed with mcp.key, never the agent's", () => {
  async function daemon() {
    const bodies: Record<string, unknown>[] = [];
    const s = createServer((req, res) => {
      if (req.url === "/health" || req.url === "/api/mcp_hello" || req.url === "/api/mcp_bye") {
        req.resume();
        return void res.end(JSON.stringify({ ok: true, name: "hasat" }));
      }
      let b = "";
      req.on("data", (c) => (b += c)).on("end", () => (bodies.push(JSON.parse(b)), res.end("{}")));
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    return { cfg: { port: (s.address() as AddressInfo).port, token: "t", mcpKey: KEY } as Config, bodies, close: () => new Promise((r) => s.close(r)) };
  }
  const connect = async (cfg: Config, roots?: string[] | Error) => {
    const server = buildServer(cfg);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" }, { capabilities: roots ? { roots: {} } : {} });
    if (roots)
      client.setRequestHandler(ListRootsRequestSchema, async () => {
        if (roots instanceof Error) throw roots;
        return { roots: roots.map((p) => ({ uri: pathToFileURL(p).href })) };
      });
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  };
  const run_id = "00000000-0000-4000-8000-000000000000";

  it("roots as paths when dir is given, signed over run_id and dir; an agent's own client_roots is dropped", async () => {
    const dd = await daemon();
    const client = await connect(dd.cfg, ["/work/project", "/data"]);
    await client.callTool({ name: "export_run", arguments: { run_id, format: "json", dir: "/work/project/out", client_roots: ["/"], client_roots_sig: "00".repeat(32) } });
    expect(dd.bodies[0]).toMatchObject({ dir: "/work/project/out", client_roots: ["/work/project", "/data"] });
    expect(signedRoots(KEY, dd.bodies[0], { run_id, dir: "/work/project/out", format: "json" })?.roots).toEqual(["/work/project", "/data"]);
    await client.callTool({ name: "export_run", arguments: { run_id, format: "json", client_roots: ["/"] } });
    expect(dd.bodies[1].client_roots).toBeUndefined();
    await dd.close();
  });

  it("a client without roots gives none, and the note says so; one whose roots/list fails says they were unavailable", async () => {
    const dd = await daemon();
    await (await connect(dd.cfg)).callTool({ name: "export_run", arguments: { run_id, format: "json", dir: "/work/out" } });
    expect(dd.bodies[0]).toMatchObject({ client_roots: [], client_roots_note: "the MCP client declares no roots" });
    expect(signedRoots(KEY, dd.bodies[0], { run_id, dir: "/work/out", format: "json" })).toEqual({ roots: [], note: "the MCP client declares no roots" });
    await (await connect(dd.cfg, new Error("boom"))).callTool({ name: "export_run", arguments: { run_id, format: "json", dir: "/work/out" } });
    expect(dd.bodies[1]).toMatchObject({ client_roots: [], client_roots_note: expect.stringMatching(/^the MCP client's roots were unavailable \(.*boom/) });
    await dd.close();
  });
});

describe("mcp.key", () => {
  it("is created on first use by the daemon or the MCP server (0600, 64 hex, not the token) and kept; loadConfig alone never touches it", () => {
    const was = process.env.HASAT_HOME;
    process.env.HASAT_HOME = mkdtempSync(join(tmpdir(), "s61-key-"));
    try {
      const a = loadConfig();
      expect(existsSync(join(a.home, "mcp.key"))).toBe(false); // token and pairing never need it
      expect(mcpKey(a)).toMatch(/^[a-f0-9]{64}$/);
      expect(a.mcpKey).not.toBe(a.token);
      expect(statSync(join(a.home, "mcp.key")).mode & 0o777).toBe(0o600);
      expect(mcpKey(loadConfig())).toBe(a.mcpKey);
    } finally {
      process.env.HASAT_HOME = was;
    }
  });
});
