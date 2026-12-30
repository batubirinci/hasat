import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import path, { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteJob, Row } from "@hasat/shared";
import { exportRun, scrape, type Deps } from "../src/api";
import { loadConfig, loadFileConfig, mcpKey, signRoots, signedRoots } from "../src/config";
import { existingPart, tooBroad } from "../src/exportfile";
import type { Hub, HubConn, RunEvent } from "../src/hub";
import { openStore } from "../src/store";

const KEY = "ab".repeat(32);
const tmp = (p: string) => realpathSync(mkdtempSync(join(tmpdir(), p)));
function deps(rows: Row[] = [{ name: "A" }], home = tmp("s61-sec-")): Deps {
  const hub = {
    run: (_c: HubConn, _id: string, _job: RemoteJob, on: (e: RunEvent) => void) =>
      setTimeout(() => [{ type: "rows", startIdx: 0, rows } as RunEvent, { type: "done", status: "completed" } as RunEvent].forEach(on), 0),
    pick: () => undefined,
    list: () => [{ id: "c1" }],
  } as unknown as Hub;
  return { cfg: { home, port: 0, token: "t", extensionDir: "", mcpKey: KEY }, store: openStore(join(home, "t.db")), hub, instance: async () => ({ id: "c1", kind: "headless" }) as HubConn };
}
const runOf = async (d: Deps) => (await scrape(d, { mode: "details", urls: ["https://a.test/1"] })).run_id;
type Args = { format?: string; path?: string; template?: string };
/** export_run as the MCP tools send it: roots signed for exactly these arguments, at ts. */
const viaMcp = (d: Deps, run_id: string, dir: string, roots: string[], args: Args = {}, ts?: number) =>
  exportRun(d, { run_id, dir, format: "json", ...args, ...signRoots(KEY, roots, undefined, { run_id, dir, format: "json", ...args }, ts) }) as Promise<{ path: string }>;
const env = { HOME: process.env.HOME, HASAT_HOME: process.env.HASAT_HOME };
afterEach(() => {
  Object.assign(process.env, env);
  vi.restoreAllMocks();
});

describe("the walk up to the nearest existing folder always ends", () => {
  it("a missing Windows drive: dirname of Z:\\ is Z:\\ — no endless loop, nothing found", () => {
    expect(existingPart("Z:\\a\\b", path.win32, () => false)).toBeUndefined();
    expect(existingPart("Z:\\a\\b", path.win32, (p) => p === "Z:\\")).toEqual({ at: "Z:\\", rest: ["a", "b"] });
    expect(existingPart("/x/y", path.posix, () => false)).toBeUndefined();
    expect(existingPart("/x/y", path.posix, (p) => p === "/")).toEqual({ at: "/", rest: ["x", "y"] });
  });
});

describe.skipIf(process.platform !== "darwin")("macOS: other names of /, the home folder and their parents are too broad", () => {
  it("/.nofollow, /System/Volumes/Data and /.vol, /.resolve; the account's home even under another HOME", () => {
    process.env.HOME = tmp("s61-home-");
    const real = userInfo().homedir;
    for (const p of ["/", "/.nofollow", "/.nofollow/", "/System/Volumes/Data", `/System/Volumes/Data${real}`, `/.nofollow${real}`, real, dirname(real), "/.vol/1/2", "/.resolve/1/2", process.env.HOME, `/System/Volumes/Data${process.env.HOME}`])
      expect(tooBroad(p), p).toBe(true);
    expect(tooBroad(tmp("s61-sub-"))).toBe(false);
    expect(tooBroad(`/.nofollow${tmp("s61-sub-")}`)).toBe(false);
  });

  it("client roots under an alias are dropped; a dir under an alias resolves to the folder it names", async () => {
    const home = (process.env.HOME = tmp("s61-home-"));
    const d = deps();
    const run_id = await runOf(d);
    const allowed = tmp("s61-allowed-");
    await expect(viaMcp(d, run_id, join(allowed, "x"), ["/.nofollow/"])).rejects.toThrow(/too broad to allow/);
    await expect(viaMcp(d, run_id, join(home, "Library"), [`/System/Volumes/Data${home}`])).rejects.toThrow(/too broad to allow/);
    expect(existsSync(join(home, "Library"))).toBe(false);
    d.cfg.exportDirs = [allowed];
    expect((await viaMcp(d, run_id, `/.nofollow${allowed}/x`, [])).path).toBe(join(allowed, "x", `${run_id}.json`));
    expect((await viaMcp(d, run_id, `/System/Volumes/Data${allowed}/y`, [])).path).toBe(join(allowed, "y", `${run_id}.json`));
    const st = statSync(allowed);
    await expect(viaMcp(d, run_id, `/.vol/${st.dev}/${st.ino}`, [])).rejects.toThrow(/not inside an allowed export folder/);
  });
});

// Only a test fixture. Always change the timestamp actually covered by the signature.
const tamperTimestamp = (sig: ReturnType<typeof signRoots>) => ({ ...sig, client_roots_ts: sig.client_roots_ts - 1 });

describe("a signature covers the whole export and expires", () => {
  it("timestamp tamper fixture really changes the signed timestamp even after a 1ms tick", () => {
    const ts = 1_700_000_000_000;
    const a = { run_id: "synthetic-run", dir: "/tmp/synthetic-signed-root", format: "json" };
    const sig = signRoots(KEY, [a.dir], undefined, a, ts);
    vi.spyOn(Date, "now").mockReturnValue(ts + 1);
    expect(signedRoots(KEY, sig, a)).toMatchObject({ roots: [a.dir] });
    const altered = tamperTimestamp(sig);
    expect(altered.client_roots_ts).not.toBe(sig.client_roots_ts);
    expect(signedRoots(KEY, altered, a)).toBeUndefined();
  });

  it("replayed with another format, file name or template, too old or from the future: the roots are ignored", async () => {
    const root = tmp("s61-root-");
    const d = deps();
    const run_id = await runOf(d);
    const signedFor = (args: Args, ts?: number) => signRoots(KEY, [root], undefined, { run_id, dir: root, format: "json", ...args }, ts);
    const call = (args: Args, sig: object) => exportRun(d, { run_id, dir: root, format: "json", ...args, ...sig });
    const original = signedFor({});
    const altered = tamperTimestamp(original);
    expect(altered.client_roots_ts).not.toBe(original.client_roots_ts);
    for (const [args, sig] of [
      [{ format: "csv" }, signedFor({})], // signed for json
      [{ path: "b.json" }, signedFor({ path: "a.json" })],
      [{ template: "{index}" }, signedFor({})],
      [{}, signedFor({}, Date.now() - 61_000)],
      [{}, signedFor({}, Date.now() + 6_000)],
      [{}, altered], // the time is signed too
    ] as const)
      await expect(call(args, sig), JSON.stringify(args)).rejects.toThrow(/not inside an allowed export folder/);
    expect(readdirSync(root)).toEqual([]);
    expect(((await call({ path: "a.json" }, signedFor({ path: "a.json" }, Date.now() + 4_000))) as { path: string }).path).toBe(join(root, "a.json")); // small skew is fine
  });
});

describe("the refusal names the allowed folders only to the MCP tools", () => {
  it("a call without a valid roots signature gets a refusal without the list", async () => {
    const [allowed, other] = [tmp("s61-allowed-"), tmp("s61-other-")];
    const d = deps();
    d.cfg.exportDirs = [allowed];
    const run_id = await runOf(d);
    const bare = await (exportRun(d, { run_id, format: "json", dir: other }) as Promise<unknown>).catch((e: Error) => e.message);
    expect(bare).toMatch(/not inside an allowed export folder — add the folder to "export_dirs"/);
    expect(bare).not.toContain(allowed);
    await expect(viaMcp(d, run_id, other, [])).rejects.toThrow(new RegExp(`allowed: ${allowed}\\)`));
  });
});

describe("export_dirs policy", () => {
  it("/, the home folder or above it are ignored with a warning at start", () => {
    const home = (process.env.HOME = tmp("s61-home-"));
    const cfgHome = tmp("s61-cfg-");
    writeFileSync(join(cfgHome, "config.json"), JSON.stringify({ export_dirs: ["/", home, dirname(home), join(home, "data")] }));
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    loadFileConfig(cfgHome);
    expect(warn.mock.calls.map((c) => String(c[0]))).toHaveLength(3);
  });

  it("never a folder inside HASAT_HOME, even when export_dirs reaches it", async () => {
    const parent = tmp("s61-parent-");
    const home = join(parent, "hasat");
    mkdirSync(home);
    const d = deps(undefined, home);
    d.cfg.exportDirs = [parent];
    const run_id = await runOf(d);
    for (const dir of [home, join(home, "x"), join(home, "exports")]) await expect(viaMcp(d, run_id, dir, [], { path: "config.json" })).rejects.toThrow(/HASAT_HOME|not inside/);
    expect(existsSync(join(home, "x"))).toBe(false);
    expect((await viaMcp(d, run_id, join(parent, "out"), [])).path).toBe(join(parent, "out", `${run_id}.json`));
  });
});

describe("secret files", () => {
  it("HASAT_HOME becomes 0700; loadConfig writes the token only", () => {
    const home = tmp("s61-home-");
    chmodSync(home, 0o755);
    process.env.HASAT_HOME = home;
    const c = loadConfig();
    expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(readdirSync(home)).toEqual(["token"]);
    expect(c.mcpKey).toBeUndefined();
  });

  it("a malformed mcp.key is replaced whole at 0600 (no temp file left); an empty one is waited for briefly, then replaced", () => {
    const home = tmp("s61-home-");
    writeFileSync(join(home, "mcp.key"), "not a key", { mode: 0o644 });
    const key = mcpKey({ home });
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(readFileSync(join(home, "mcp.key"), "utf8")).toBe(key);
    expect(statSync(join(home, "mcp.key")).mode & 0o777).toBe(0o600);
    expect(readdirSync(home)).toEqual(["mcp.key"]);
    const home2 = tmp("s61-home-");
    writeFileSync(join(home2, "mcp.key"), "");
    expect(mcpKey({ home: home2 })).toMatch(/^[a-f0-9]{64}$/);
    expect(mcpKey({ home, mcpKey: undefined })).toBe(key); // kept
  });

  it("an unreadable mcp.key costs only the client roots: no throw, and the token still loads", () => {
    const home = tmp("s61-home-");
    writeFileSync(join(home, "mcp.key"), "ab".repeat(32), { mode: 0o000 });
    process.env.HASAT_HOME = home;
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const c = loadConfig();
    expect(c.token).toMatch(/^[a-f0-9]{64}$/);
    if (process.getuid?.() !== 0) {
      expect(mcpKey(c)).toBeUndefined();
      expect(String(warn.mock.calls[0]?.[0])).toMatch(/mcp\.key/);
    }
    chmodSync(join(home, "mcp.key"), 0o600);
  });
});
