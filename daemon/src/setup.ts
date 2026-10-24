import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, relative } from "node:path";

export type SetupOpts = {
  repo: string;
  homeDir: string;
  hasatHome: string;
  nodePath: string;
  cliPath: string;
  env: Record<string, string | undefined>;
  /** Runs a command; `missing` = it is not installed. */
  run: (cmd: string, args: string[]) => { missing: boolean; status: number | null; stderr?: string };
  /** The native host's files; throws when there is no browser (or no support) for it. */
  installNative: () => string[];
  now: () => Date;
};

const q = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`); // for the command line we print

const filesOf = (d: string) =>
  readdirSync(d, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(d, join(e.parentPath, e.name)))
    .sort();

/** Same files with the same bytes. */
function sameTree(a: string, b: string): boolean {
  const [fa, fb] = [filesOf(a), filesOf(b)];
  return fa.length === fb.length && fa.every((f, i) => f === fb[i] && readFileSync(join(a, f)).equals(readFileSync(join(b, f))));
}

/**
 * The env of the MCP registration: only what the user set (under any name config.ts honours), as the ABSOLUTE home and
 * the port the daemon resolved, so the MCP server, the native host and the backup all use one home (a relative one would
 * resolve against Claude Code's cwd).
 */
export function registrationEnv(cfg: { home: string; port: number }, userSet: (name: "HOME" | "PORT") => string | undefined): Record<string, string> {
  return { ...(userSet("HOME") ? { HASAT_HOME: cfg.home } : {}), ...(userSet("PORT") ? { HASAT_PORT: String(cfg.port) } : {}) };
}

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * One command for the user-scope MCP registration, the skill in ~/.claude/skills and the Chrome pairing; the lines to print.
 * Each step reports its own failure and the rest still runs: it never throws, so the caller always has every line to print;
 * `ok` is false when the registration or the skill failed. A running daemon is not touched: other sessions share it.
 */
export async function setup(o: SetupOpts): Promise<{ lines: string[]; ok: boolean }> {
  const lines: string[] = [];
  let ok = true;
  const step = (name: string, f: () => void) => {
    try {
      f();
    } catch (e) {
      ok = false;
      lines.push(`${name}: failed — ${why(e)}`);
    }
  };

  step("MCP", () => {
    // `-e` takes several values, so the name goes before it (as in `claude mcp add --help`), and `--` ends them
    const envArgs = ["HASAT_HOME", "HASAT_PORT"].flatMap((k) => (o.env[k] ? ["-e", `${k}=${o.env[k]}`] : []));
    const add = ["mcp", "add", "-s", "user", "hasat", ...envArgs, "--", o.nodePath, o.cliPath, "mcp"];
    const addCmd = `claude ${add.map(q).join(" ")}`;
    if (o.run("claude", ["mcp", "remove", "-s", "user", "hasat"]).missing) {
      lines.push(`MCP: claude CLI not found — run: ${addCmd}`); // a failed remove (nothing registered yet) is normal: not inspected
      return;
    }
    const { status, stderr } = o.run("claude", add);
    if (status === 0) return void lines.push("MCP: hasat registered for every project (user scope)");
    ok = false;
    const detail = stderr?.trim().slice(0, 300);
    lines.push(`MCP: claude mcp add failed (exit ${status ?? "signal"})${detail ? `: ${detail}` : ""} — run it yourself to see why: ${addCmd}`);
  });

  step("skill", () => {
    const [src, dest] = [join(o.repo, "skill"), join(o.homeDir, ".claude", "skills", "hasat")];
    if (!existsSync(src)) {
      ok = false;
      return void lines.push(`skill: no skill folder at ${src} — run setup from the Hasat repo: npm run setup`);
    }
    if (existsSync(dest) && realpathSync(dest) === realpathSync(src)) return void lines.push(`skill: ${dest} is a link to the repo's skill folder, left as is`);
    if (existsSync(dest) && !sameTree(src, dest)) {
      // never overwrite a copy that differs (the user may have edited it, or it is the previous version); copy before removing, the backup may be on another disk
      const backup = join(o.hasatHome, `skill-backup-${o.now().toISOString().replace(/[:.]/g, "-")}`);
      mkdirSync(o.hasatHome, { recursive: true });
      cpSync(dest, backup, { recursive: true, dereference: true }); // a link to the user's own folder backs up its files, not the alias
      lines.push(`skill: a copy that differs from the new one is kept in ${backup}`); // before the copy below can fail
    }
    mkdirSync(dirname(dest), { recursive: true });
    rmSync(dest, { recursive: true, force: true });
    cpSync(src, dest, { recursive: true });
    lines.push(`skill: copied to ${dest}`);
  });

  let paired = false;
  try {
    lines.push("native host installed:", ...o.installNative().map((f) => `  ${f}`));
    paired = true;
  } catch (e) {
    // the "no browser" error lists the folders it checked after a ";" and a newline: the reason is the first part
    lines.push(`native host skipped: ${why(e).split(/[;\n]/)[0]} — headless mode works without it`);
  }

  lines.push(
    "",
    "Left for you, nobody can automate it:",
    `  Chrome → chrome://extensions → Developer mode → Load unpacked → ${join(o.repo, "extension", "dist")}`,
    paired ? "  (it pairs by itself)" : `  then paste the token from \`node ${q(o.cliPath)} token\` in the Hasat masası → Bağlantılar`,
    "  restart Claude Code, so it starts the new MCP server",
    `If you upgraded, a running daemon is still the old build — run: node ${q(o.cliPath)} stop`,
  );
  return { lines, ok };
}
