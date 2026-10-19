import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig, loadFileConfig } from "../src/config";

afterEach(() => {
  delete process.env.SCRAPER61_HOME;
  delete process.env.SCRAPER61_PORT;
});

describe("loadConfig", () => {
  it("creates a 64-hex token with mode 0600 and keeps it", () => {
    process.env.SCRAPER61_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    const a = loadConfig();
    expect(a.token).toMatch(/^[a-f0-9]{64}$/);
    expect(statSync(join(a.home, "token")).mode & 0o777).toBe(0o600);
    expect(loadConfig().token).toBe(a.token);
  });

  it("keeps an existing token and tightens its mode to 0600", () => {
    const home = (process.env.SCRAPER61_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-")));
    writeFileSync(join(home, "token"), "cd".repeat(32), { mode: 0o644 });
    expect(loadConfig().token).toBe("cd".repeat(32));
    expect(statSync(join(home, "token")).mode & 0o777).toBe(0o600);
  });

  it("resolves a relative SCRAPER61_HOME to an absolute path", () => {
    const home = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    process.env.SCRAPER61_HOME = relative(process.cwd(), home);
    expect(loadConfig().home).toBe(home);
  });

  it("reads the port from SCRAPER61_PORT, default 7878", () => {
    process.env.SCRAPER61_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    expect(loadConfig().port).toBe(7878);
    process.env.SCRAPER61_PORT = "17999";
    expect(loadConfig().port).toBe(17999);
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
