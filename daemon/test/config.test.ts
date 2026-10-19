import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";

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

  it("reads the port from SCRAPER61_PORT, default 7878", () => {
    process.env.SCRAPER61_HOME = mkdtempSync(join(tmpdir(), "s61-cfg-"));
    expect(loadConfig().port).toBe(7878);
    process.env.SCRAPER61_PORT = "17999";
    expect(loadConfig().port).toBe(17999);
  });
});
