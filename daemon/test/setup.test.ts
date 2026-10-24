import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { setup, type SetupOpts } from "../src/setup";

/** A repo with a skill and a built extension, a home with ~/.hasat, and a run() that records the commands it is given. */
function world(o: { claude?: "ok" | "missing" | "add-fails"; native?: "ok" | "no-browser" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "hasat-setup-"));
  const repo = join(root, "repo");
  mkdirSync(join(repo, "skill", "recipes"), { recursive: true });
  writeFileSync(join(repo, "skill", "SKILL.md"), "---\nname: hasat\n---\nnew skill\n");
  writeFileSync(join(repo, "skill", "recipes", "a.recipe.json"), "{}");
  mkdirSync(join(repo, "extension", "dist"), { recursive: true });
  const homeDir = join(root, "home");
  mkdirSync(join(homeDir, ".hasat"), { recursive: true });
  const ran: string[][] = [];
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
      return { missing: false, status: o.claude === "add-fails" && args[1] === "add" ? 1 : 0 };
    },
    installNative: () => {
      if (o.native === "no-browser") throw new Error("no supported browser found");
      return ["/home/.hasat/native-host"];
    },
    now: () => new Date("2026-10-24T12:00:00Z"),
  };
  return { repo, homeDir, ran, opts };
}

describe("setup: one command for the MCP server, the skill, the Chrome pairing and what is left by hand", () => {
  it("registers Hasat for every project (user scope), copies the skill to ~/.claude/skills/hasat, installs the native host, names the extension step", async () => {
    const w = world();
    const lines = await setup(w.opts);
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

  it("a skill copy the user changed is moved to ~/.hasat/skill-backup-<time> first, never overwritten in place; an identical one is just replaced", async () => {
    const w = world();
    const dest = join(w.homeDir, ".claude", "skills", "hasat");
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, "SKILL.md"), "my own notes");
    const lines = await setup(w.opts);
    const backups = readdirSync(join(w.homeDir, ".hasat")).filter((f) => f.startsWith("skill-backup-"));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(w.homeDir, ".hasat", backups[0], "SKILL.md"), "utf8")).toBe("my own notes");
    expect(readFileSync(join(dest, "SKILL.md"), "utf8")).toContain("new skill");
    expect(lines.join("\n")).toContain(backups[0]);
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
    const text = (await setup(w.opts)).join("\n");
    expect(text).toMatch(/claude CLI not found — run: claude mcp add -s user hasat -- \/opt\/node\/bin\/node .*cli\.mjs mcp/);
    expect(text).toMatch(/native host skipped: no supported browser found — headless mode works without it/);
    expect(text).toMatch(/paste the token from `node .*cli\.mjs token` in the Hasat masası/); // no pairing: the token by hand
    expect(existsSync(join(w.homeDir, ".claude", "skills", "hasat", "SKILL.md"))).toBe(true);
  });

  it("a failed claude mcp add is reported, not hidden", async () => {
    const w = world({ claude: "add-fails" });
    expect((await setup(w.opts)).join("\n")).toMatch(/MCP: claude mcp add failed \(exit 1\)/);
  });
});
