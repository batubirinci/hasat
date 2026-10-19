import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dbFile, loadConfig, loadFileConfig } from "../src/config";

const HOME = process.env.HOME;
// every test gets a fake user home: neither this code nor the code before it may ever touch the real ~/.scraper61 or ~/.hasat
beforeEach(() => {
  process.env.HOME = mkdtempSync(join(tmpdir(), "s61-home-"));
});
afterEach(() => {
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

  it("leaves ~/.scraper61 alone when ~/.hasat already exists", () => {
    const { old, hasat } = oldHome();
    mkdirSync(hasat);
    expect(loadConfig().home).toBe(hasat);
    expect(existsSync(join(old, "scraper61.db"))).toBe(true);
    expect(existsSync(join(hasat, "hasat.db"))).toBe(false);
  });

  it("an explicit HASAT_HOME or SCRAPER61_HOME is used as is: nothing is moved or renamed", () => {
    const { old, hasat } = oldHome();
    process.env.SCRAPER61_HOME = old;
    expect(loadConfig().home).toBe(old);
    process.env.HASAT_HOME = old;
    expect(loadConfig().home).toBe(old);
    expect(existsSync(join(old, "scraper61.db"))).toBe(true);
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
