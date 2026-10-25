import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { env } from "../src/config";
import { registrationEnv, setup, type SetupOpts } from "../src/setup";

/** A repo with a skill and a built extension, a home with ~/.hasat, and a run() that records the commands it is given. */
function world(o: { claude?: "ok" | "missing" | "add-fails" | "first-run"; native?: "ok" | "no-browser"; addStderr?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "hasat-setup-"));
  const repo = join(root, "repo");
  mkdirSync(join(repo, "skill", "recipes"), { recursive: true });
  writeFileSync(join(repo, "skill", "SKILL.md"), "---\nname: hasat\n---\nnew skill\n");
  writeFileSync(join(repo, "skill", "recipes", "a.recipe.json"), "{}");
  mkdirSync(join(repo, "extension", "dist"), { recursive: true });
  const homeDir = join(root, "home");
  mkdirSync(join(homeDir, ".hasat"), { recursive: true });
  const ran: string[][] = [];
  let nativeTried = 0;
  const opts: SetupOpts = {
    repo,
    homeDir,
    hasatHome: join(homeDir, ".hasat"),
    nodePath: "/opt/node/bin/node",
    cliPath: join(repo, "daemon", "dist", "cli.mjs"),
    env: {},
    run: (cmd, args) => {
      ran.push([cmd, ...args]);
      if (o.claude === "missing") return { missing: true, status: null };
      if (o.claude === "first-run" && args[1] === "remove") return { missing: false, status: 1 }; // nothing registered yet
      return o.claude === "add-fails" && args[1] === "add" ? { missing: false, status: 1, stderr: o.addStderr } : { missing: false, status: 0 };
    },
    installNative: () => {
      nativeTried++;
      if (o.native === "no-browser") throw new Error("no supported browser found");
      return ["/home/.hasat/native-host"];
    },
    now: () => new Date("2026-10-24T12:00:00Z"),
  };
  return { repo, homeDir, ran, opts, nativeTried: () => nativeTried, dest: join(homeDir, ".claude", "skills", "hasat") };
}

describe("setup: one command for the MCP server, the skill, the Chrome pairing and what is left by hand", () => {
  it("registers Hasat for every project (user scope), copies the skill to ~/.claude/skills/hasat, installs the native host, names the extension step", async () => {
    const w = world();
    const { lines, ok } = await setup(w.opts);
    expect(ok).toBe(true);
    expect(w.ran).toEqual([
      ["claude", "mcp", "remove", "-s", "user", "hasat"],
      ["claude", "mcp", "add", "-s", "user", "hasat", "--", "/opt/node/bin/node", w.opts.cliPath, "mcp"],
    ]);
    expect(readFileSync(join(w.homeDir, ".claude", "skills", "hasat", "SKILL.md"), "utf8")).toContain("new skill");
    expect(existsSync(join(w.homeDir, ".claude", "skills", "hasat", "recipes", "a.recipe.json"))).toBe(true);
    const text = lines.join("\n");
    expect(text).toMatch(/MCP: hasat registered for every project/);
    expect(text).toContain(join(w.repo, "extension", "dist")); // Load unpacked → this folder
    expect(text).toMatch(/restart Claude Code/i);
    expect(text).toContain("/home/.hasat/native-host");
    expect(text).toContain("it pairs by itself");
  });

  it("a skill copy that differs from the new one is kept in ~/.hasat/skill-backup-<time> first, never overwritten in place; an identical one is just replaced", async () => {
    const w = world();
    const dest = join(w.homeDir, ".claude", "skills", "hasat");
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, "SKILL.md"), "my own notes");
    const { lines } = await setup(w.opts);
    const backups = readdirSync(join(w.homeDir, ".hasat")).filter((f) => f.startsWith("skill-backup-"));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(w.homeDir, ".hasat", backups[0], "SKILL.md"), "utf8")).toBe("my own notes");
    expect(readFileSync(join(dest, "SKILL.md"), "utf8")).toContain("new skill");
    expect(lines.join("\n")).toContain(`a copy that differs from the new one is kept in ${join(w.homeDir, ".hasat", backups[0])}`);
    expect(lines.join("\n")).not.toMatch(/your|changed/); // an untouched old version after a git pull differs too: no claim about who changed it
    await setup(w.opts); // now identical: no second backup
    expect(readdirSync(join(w.homeDir, ".hasat")).filter((f) => f.startsWith("skill-backup-"))).toHaveLength(1);
  });

  it("a daemon home or port of its own goes into the MCP registration, after the name: -e takes several values and would swallow it", async () => {
    const w = world();
    await setup({ ...w.opts, env: { HASAT_HOME: "/data/hasat", HASAT_PORT: "17999" } });
    expect(w.ran[1]).toEqual(["claude", "mcp", "add", "-s", "user", "hasat", "-e", "HASAT_HOME=/data/hasat", "-e", "HASAT_PORT=17999", "--", "/opt/node/bin/node", w.opts.cliPath, "mcp"]);
  });

  it("without the claude CLI, or with no browser for the native host, it says what to do and still does the rest", async () => {
    const w = world({ claude: "missing", native: "no-browser" });
    const text = (await setup(w.opts)).lines.join("\n");
    expect(text).toMatch(/claude CLI not found — run: claude mcp add -s user hasat -- \/opt\/node\/bin\/node .*cli\.mjs mcp/);
    expect(text).toMatch(/native host skipped: no supported browser found — headless mode works without it/);
    expect(text).toMatch(/paste the token from `node .*cli\.mjs token` in the Hasat masası/); // no pairing: the token by hand
    expect(existsSync(join(w.homeDir, ".claude", "skills", "hasat", "SKILL.md"))).toBe(true);
  });

  it("a failed claude mcp add is reported, not hidden", async () => {
    const w = world({ claude: "add-fails", addStderr: `  error: ${"x".repeat(400)}\n` });
    const { lines, ok } = await setup(w.opts);
    expect(ok).toBe(false); // the cli exits non-zero
    const line = lines.find((l) => l.startsWith("MCP:"))!;
    expect(line).toMatch(/MCP: claude mcp add failed \(exit 1\): error: x+ — run it yourself/);
    expect(line.match(/x{10,}/)![0]).toHaveLength(300 - "error: ".length); // the first 300 characters of stderr
    expect(lines.join("\n")).toMatch(/restart Claude Code/i); // the rest still printed
  });

  it("a first run, where claude mcp remove exits non-zero because nothing is registered yet, is a normal registration", async () => {
    const w = world({ claude: "first-run" });
    const { lines, ok } = await setup(w.opts);
    expect(ok).toBe(true);
    expect(lines.join("\n")).toMatch(/MCP: hasat registered for every project/);
    expect(lines.join("\n")).not.toMatch(/failed/);
    expect(w.ran.map((r) => r[2])).toEqual(["remove", "add"]);
  });

  it("a skill step that fails (no skill folder next to a copied cli) is reported on its own: the MCP line, the native host and the extension steps all still come, and setup() resolves", async () => {
    const w = world();
    rmSync(join(w.repo, "skill"), { recursive: true });
    const { lines, ok } = await setup(w.opts);
    const text = lines.join("\n");
    expect(ok).toBe(false);
    expect(text).toMatch(/MCP: hasat registered for every project/);
    expect(text).toContain(`skill: no skill folder at ${join(w.repo, "skill")} — run setup from the Hasat repo: npm run setup`);
    expect(w.nativeTried()).toBe(1);
    expect(text).toContain("/home/.hasat/native-host");
    expect(text).toContain(join(w.repo, "extension", "dist"));
    expect(text).toMatch(/restart Claude Code/i);
  });

  it("a skill destination that is a file is reported as a failed skill step, left alone, and the rest of setup still runs", async () => {
    const w = world();
    mkdirSync(join(w.homeDir, ".claude", "skills"), { recursive: true });
    writeFileSync(w.dest, "not a folder");
    const { lines, ok } = await setup(w.opts);
    const text = lines.join("\n");
    expect(ok).toBe(false);
    expect(text).toMatch(/skill: failed — /);
    expect(text).toMatch(/MCP: hasat registered for every project/);
    expect(w.nativeTried()).toBe(1);
    expect(readFileSync(w.dest, "utf8")).toBe("not a folder");
  });

  it.skipIf(process.getuid?.() === 0)("a copy that fails after the backup was made still reports the backup path, then the failure; the rest of setup runs", async () => {
    const w = world();
    mkdirSync(w.dest, { recursive: true });
    writeFileSync(join(w.dest, "SKILL.md"), "mine"); // differs from the repo's skill → backed up
    chmodSync(join(w.repo, "skill", "recipes", "a.recipe.json"), 0o000); // the copy into place cannot read it
    const { lines, ok } = await setup(w.opts);
    const text = lines.join("\n");
    expect(ok).toBe(false);
    expect(text).toMatch(/skill: a copy that differs from the new one is kept in .*skill-backup-[^\n]*\nskill: failed — /);
    expect(text).toMatch(/MCP: hasat registered for every project/);
    expect(w.nativeTried()).toBe(1);
  });

  it("a dest that is a link to the repo's skill folder is left as is; a link to another folder is backed up as real files, and the other folder is untouched", async () => {
    const w = world();
    mkdirSync(join(w.homeDir, ".claude", "skills"), { recursive: true });
    symlinkSync(join(w.repo, "skill"), w.dest);
    expect((await setup(w.opts)).lines.join("\n")).toMatch(/is a link to the repo's skill folder, left as is/);
    expect(lstatSync(w.dest).isSymbolicLink()).toBe(true);

    rmSync(w.dest);
    const mine = join(w.homeDir, "my-skills");
    mkdirSync(mine);
    writeFileSync(join(mine, "mine.md"), "my notes");
    symlinkSync(mine, w.dest);
    await setup(w.opts);
    const backup = join(w.homeDir, ".hasat", readdirSync(join(w.homeDir, ".hasat")).find((f) => f.startsWith("skill-backup-"))!);
    expect(lstatSync(backup).isSymbolicLink()).toBe(false); // dereferenced: real files, not an alias
    expect(lstatSync(join(backup, "mine.md")).isFile()).toBe(true);
    expect(readFileSync(join(backup, "mine.md"), "utf8")).toBe("my notes");
    expect(readFileSync(join(mine, "mine.md"), "utf8")).toBe("my notes"); // the user's own folder is not touched
    expect(lstatSync(w.dest).isDirectory()).toBe(true); // the link is replaced by the real copy
    expect(readFileSync(join(w.dest, "SKILL.md"), "utf8")).toContain("new skill");
  });
});

describe("registrationEnv: the registration pins the absolute home and port, only when the user set them", () => {
  const cfg = { home: "/abs/data", port: 17999 };
  it("sets nothing when the user set neither", () => expect(registrationEnv(cfg, () => undefined)).toEqual({}));
  it("a relative HASAT_HOME becomes the absolute cfg.home, never the relative text", () => {
    expect(registrationEnv(cfg, (n) => (n === "HOME" ? "./data" : undefined))).toEqual({ HASAT_HOME: "/abs/data" });
  });
  it("a port alone is pinned as HASAT_PORT", () => expect(registrationEnv(cfg, (n) => (n === "PORT" ? "17999" : undefined))).toEqual({ HASAT_PORT: "17999" }));
  it("the legacy SCRAPER61_ names count (config.ts env()), and what is forwarded is HASAT_*", () => {
    const old = { h: process.env.SCRAPER61_HOME, p: process.env.SCRAPER61_PORT, nh: process.env.HASAT_HOME, np: process.env.HASAT_PORT };
    try {
      delete process.env.HASAT_HOME;
      delete process.env.HASAT_PORT;
      process.env.SCRAPER61_HOME = "../old-relative";
      process.env.SCRAPER61_PORT = "17999";
      expect(registrationEnv(cfg, env)).toEqual({ HASAT_HOME: "/abs/data", HASAT_PORT: "17999" });
    } finally {
      for (const [k, v] of [["SCRAPER61_HOME", old.h], ["SCRAPER61_PORT", old.p], ["HASAT_HOME", old.nh], ["HASAT_PORT", old.np]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v);
    }
  });
  it("the pinned values land in the claude mcp add args, absolute", async () => {
    const w = world();
    await setup({ ...w.opts, env: registrationEnv(cfg, () => "./data") });
    expect(w.ran[1]).toEqual(["claude", "mcp", "add", "-s", "user", "hasat", "-e", "HASAT_HOME=/abs/data", "-e", "HASAT_PORT=17999", "--", "/opt/node/bin/node", w.opts.cliPath, "mcp"]);
  });
});
