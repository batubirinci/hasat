import * as fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dbFile, loadConfig, loadFileConfig } from "../src/config";

// lets a test run something just before config.ts renames (another process winning the race, or a failing rename)
const hook = vi.hoisted(() => ({ beforeRename: undefined as undefined | ((from: string, to: string) => void) }));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  return { ...real, renameSync: (a: string, b: string) => (hook.beforeRename?.(a, b), real.renameSync(a, b)) };
});

const HOME = process.env.HOME;
// every test gets a fake user home: neither this code nor the code before it may ever touch the real ~/.scraper61 or ~/.hasat
beforeEach(() => {
  process.env.HOME = mkdtempSync(join(tmpdir(), "s61-home-"));
});
afterEach(() => {
  hook.beforeRename = undefined;
  vi.restoreAllMocks();
  for (const k of ["HASAT_HOME", "HASAT_PORT", "SCRAPER61_HOME", "SCRAPER61_PORT"]) delete process.env[k];
  process.env.HOME = HOME;
});

describe("loadConfig", () => {
  it("creates a 64-hex token with mode 0600 and keeps it", () => {
    process.env.HASAT_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    const a = loadConfig();
    expect(a.token).toMatch(/^[a-f0-9]{64}$/);
    expect(statSync(join(a.home, "token")).mode & 0o777).toBe(0o600);
    expect(loadConfig().token).toBe(a.token);
  });

  it("keeps an existing token and tightens its mode to 0600", () => {
    const home = (process.env.HASAT_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-")));
    writeFileSync(join(home, "token"), "cd".repeat(32), { mode: 0o644 });
    expect(loadConfig().token).toBe("cd".repeat(32));
    expect(statSync(join(home, "token")).mode & 0o777).toBe(0o600);
  });

  it("resolves a relative HASAT_HOME to an absolute path", () => {
    const home = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    process.env.HASAT_HOME = relative(process.cwd(), home);
    expect(loadConfig().home).toBe(home);
  });

  it("reads the port from HASAT_PORT, default 7878", () => {
    process.env.HASAT_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    expect(loadConfig().port).toBe(7878);
    process.env.HASAT_PORT = "17999";
    expect(loadConfig().port).toBe(17999);
  });

  it("still reads SCRAPER61_HOME / SCRAPER61_PORT when the HASAT_ name is unset; HASAT_ wins", () => {
    const legacy = (process.env.SCRAPER61_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-")));
    process.env.SCRAPER61_PORT = "17998";
    expect(loadConfig()).toMatchObject({ home: legacy, port: 17998 });
    const home = (process.env.HASAT_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-")));
    process.env.HASAT_PORT = "17997";
    expect(loadConfig()).toMatchObject({ home, port: 17997 });
  });

  it("an empty HASAT_ value falls through to the SCRAPER61_ one, then to the default", () => {
    const legacy = (process.env.SCRAPER61_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-")));
    process.env.HASAT_HOME = process.env.HASAT_PORT = "";
    process.env.SCRAPER61_PORT = "17996";
    expect(loadConfig()).toMatchObject({ home: legacy, port: 17996 });
    process.env.SCRAPER61_HOME = process.env.SCRAPER61_PORT = "";
    expect(loadConfig()).toMatchObject({ home: join(process.env.HOME as string, ".hasat"), port: 7878 });
  });
});

describe("migration from scraper61", () => {
  /** A fake user home holding a scraper61 data dir. */
  function oldHome() {
    const user = process.env.HOME as string;
    const old = join(user, ".scraper61");
    mkdirSync(join(old, "headless-profile"), { recursive: true });
    writeFileSync(join(old, "token"), "ef".repeat(32), { mode: 0o600 });
    for (const f of ["scraper61.db", "scraper61.db-wal", "headless-profile/Local State"]) writeFileSync(join(old, f), f);
    return { user, old, hasat: join(user, ".hasat") };
  }

  it("moves ~/.scraper61 to ~/.hasat once, and scraper61.db (with its WAL) to hasat.db", () => {
    const { old, hasat } = oldHome();
    const cfg = loadConfig();
    expect(cfg).toMatchObject({ home: hasat, token: "ef".repeat(32) });
    expect(existsSync(old)).toBe(false);
    expect(readFileSync(join(hasat, "hasat.db"), "utf8")).toBe("scraper61.db");
    expect(readFileSync(join(hasat, "hasat.db-wal"), "utf8")).toBe("scraper61.db-wal");
    expect(existsSync(join(hasat, "scraper61.db"))).toBe(false);
    expect(readFileSync(join(hasat, "headless-profile/Local State"), "utf8")).toBe("headless-profile/Local State");
    expect(loadConfig().token).toBe("ef".repeat(32));
  });

  it("finishes a db rename that was interrupted after the directory move", () => {
    const user = process.env.HOME as string;
    mkdirSync(join(user, ".hasat"));
    writeFileSync(join(user, ".hasat", "scraper61.db"), "db");
    loadConfig();
    expect(readFileSync(join(user, ".hasat", "hasat.db"), "utf8")).toBe("db");
    expect(existsSync(join(user, ".hasat", "scraper61.db"))).toBe(false);
  });

  it("moves into an empty ~/.hasat", () => {
    const { old, hasat } = oldHome();
    mkdirSync(hasat);
    expect(loadConfig()).toMatchObject({ home: hasat, token: "ef".repeat(32) });
    expect(existsSync(old)).toBe(false);
    expect(readFileSync(join(hasat, "hasat.db"), "utf8")).toBe("scraper61.db");
  });

  it("both hold data: keeps using ~/.hasat, leaves ~/.scraper61 alone and warns naming both", () => {
    const { old, hasat } = oldHome();
    mkdirSync(hasat);
    writeFileSync(join(hasat, "token"), "12".repeat(32));
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(loadConfig()).toMatchObject({ home: hasat, token: "12".repeat(32) });
    expect(existsSync(join(old, "scraper61.db"))).toBe(true);
    expect(existsSync(join(hasat, "hasat.db"))).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(old));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(hasat));
  });

  it("another process moving the dir first is no error", () => {
    const { old, hasat } = oldHome();
    hook.beforeRename = (from, to) => {
      hook.beforeRename = undefined;
      if (from === old) fs.renameSync(from, to); // the other process wins; our rename then fails with ENOENT
    };
    expect(loadConfig()).toMatchObject({ home: hasat, token: "ef".repeat(32) });
    expect(readFileSync(join(hasat, "hasat.db"), "utf8")).toBe("scraper61.db");
  });

  it("a failed move names the dirs, the error code and what to do", () => {
    const { old, hasat } = oldHome();
    hook.beforeRename = () => {
      throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
    };
    expect(() => loadConfig()).toThrow(`could not move ${old} to ${hasat} (EXDEV): move it by hand, or set HASAT_HOME=${old}`);
    hook.beforeRename = undefined;
    fs.symlinkSync(join(process.env.HOME as string, "nowhere"), hasat); // a dangling ~/.hasat: a real rename fails too
    expect(() => loadConfig()).toThrow(/^could not move .* \((ENOTDIR|EEXIST|EISDIR)\): move it by hand/);
    expect(existsSync(join(old, "scraper61.db"))).toBe(true);
  });

  it("SCRAPER61_HOME set to the old default is the default: it moves to ~/.hasat, with a note to switch to HASAT_HOME", () => {
    const { old, hasat } = oldHome();
    process.env.SCRAPER61_HOME = old;
    const note = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(loadConfig()).toMatchObject({ home: hasat, token: "ef".repeat(32) });
    expect(existsSync(old)).toBe(false);
    expect(note).toHaveBeenCalledWith(expect.stringMatching(/HASAT_HOME/));
  });

  it("any other explicit HASAT_HOME or SCRAPER61_HOME is used as is: nothing is moved or renamed", () => {
    const { old, hasat } = oldHome();
    const home = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    writeFileSync(join(home, "scraper61.db"), "db");
    process.env.SCRAPER61_HOME = home;
    expect(loadConfig().home).toBe(home);
    process.env.HASAT_HOME = old; // HASAT_HOME is a choice made after the rename: even the old dir is kept
    expect(loadConfig().home).toBe(old);
    expect(existsSync(join(old, "scraper61.db"))).toBe(true);
    expect(existsSync(join(home, "scraper61.db"))).toBe(true);
    expect(existsSync(hasat)).toBe(false);
  });
});

describe("dbFile", () => {
  it("is hasat.db; a home that holds only a scraper61.db (explicit, not migrated) keeps using it", () => {
    const home = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    expect(dbFile(home)).toBe(join(home, "hasat.db"));
    writeFileSync(join(home, "scraper61.db"), "");
    expect(dbFile(home)).toBe(join(home, "scraper61.db"));
    writeFileSync(join(home, "hasat.db"), "");
    expect(dbFile(home)).toBe(join(home, "hasat.db"));
  });

  it("a half-done rename (hasat.db-wal but no hasat.db) is finished first: scraper61.db never opens without its WAL", () => {
    const home = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    for (const f of ["scraper61.db", "scraper61.db-shm", "hasat.db-wal"]) writeFileSync(join(home, f), f);
    expect(dbFile(home)).toBe(join(home, "hasat.db"));
    expect(readFileSync(join(home, "hasat.db"), "utf8")).toBe("scraper61.db");
    expect(readFileSync(join(home, "hasat.db-shm"), "utf8")).toBe("scraper61.db-shm");
    expect(readFileSync(join(home, "hasat.db-wal"), "utf8")).toBe("hasat.db-wal");
    expect(existsSync(join(home, "scraper61.db"))).toBe(false);
  });
});

describe("loadFileConfig", () => {
  it("is optional; reads named sinks and tightens the mode to 0600", () => {
    const home = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    expect(loadFileConfig(home)).toEqual({ sinks: {} });
    const sinks = { hook: { type: "webhook", url: "https://h.test/x", secret: "s" }, out: { type: "csv" } };
    writeFileSync(join(home, "config.json"), JSON.stringify({ sinks }), { mode: 0o644 });
    expect(loadFileConfig(home)).toEqual({ sinks });
    expect(statSync(join(home, "config.json")).mode & 0o777).toBe(0o600);
  });

  it("reads the headless proxy", () => {
    const home = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    const proxy = { server: "http://p.test:3128", username: "u", password: "pw" };
    writeFileSync(join(home, "config.json"), JSON.stringify({ headless: { proxy } }));
    expect(loadFileConfig(home)).toEqual({ sinks: {}, proxy });
    writeFileSync(join(home, "config.json"), JSON.stringify({ headless: { proxy: { server: "p.test:3128" } } }));
    expect(() => loadFileConfig(home)).toThrow(/headless\.proxy\.server/);
  });

  it("names what is wrong without echoing secrets", () => {
    const home = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    const file = join(home, "config.json");
    writeFileSync(file, JSON.stringify({ sinks: { hook: { type: "webhook", url: "ftp://TOPSECRET@h.test", secret: "TOPSECRET" } } }));
    expect(() => loadFileConfig(home)).toThrow(/sinks\.hook/);
    expect(() => loadFileConfig(home)).not.toThrow(/TOPSECRET/);
    writeFileSync(file, '{"sinks": {"x": "TOPSECRET"');
    expect(() => loadFileConfig(home)).toThrow(/not valid JSON/);
    expect(() => loadFileConfig(home)).not.toThrow(/TOPSECRET/);
  });
});
