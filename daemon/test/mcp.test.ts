import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureTimeoutMs, DAEMON_CALL_TIMEOUT_MS, detectTimeoutMs, HUB_WAIT_CAP_MS } from "@hasat/shared";
import type { Config } from "../src/config";
import { buildServer, ensureDaemon, withProgress } from "../src/mcp";

/** A stand-in daemon on a free port that answers /health with body. */
async function daemonAnswering(body: unknown) {
  const s = createServer((_req, res) => res.end(JSON.stringify(body)));
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const cfg = { port: (s.address() as AddressInfo).port } as Config;
  return { cfg, close: () => new Promise((r) => s.close(r)) };
}

describe("ensureDaemon", () => {
  it("uses a running Hasat daemon", async () => {
    const d = await daemonAnswering({ ok: true, name: "hasat" });
    await expect(ensureDaemon(d.cfg)).resolves.toBeUndefined();
    await d.close();
  });

  it("stops with a clear error when an older scraper61 daemon holds the port", async () => {
    const d = await daemonAnswering({ ok: true }); // what scraper61's /health says
    await expect(ensureDaemon(d.cfg)).rejects.toThrow(new RegExp(`older scraper61 daemon is running on port ${d.cfg.port} — run \`node .+ stop\``));
    await d.close();
  });

  it("names the port and how to stop the other process when the port is taken by something that is not Hasat", async () => {
    const s = createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const cfg = { port: (s.address() as AddressInfo).port } as Config;
    await expect(ensureDaemon(cfg)).rejects.toThrow(new RegExp(`port ${cfg.port} is in use — is another Hasat daemon running\\? \\(run \`node .+ stop\` or \`hasat stop\` in the Hasat folder\\)`));
    await new Promise((r) => s.close(r));
  });

  /** A stand-in Hasat daemon: its boot can change (stopped and started again), its first /health can come late (a long synchronous step). */
  async function hasat(o: { boot: string; lateMs?: number }) {
    const hellos: string[] = [];
    let healths = 0;
    const s = createServer((req, res) => {
      req.resume();
      if (req.url === "/api/mcp_hello") hellos.push(o.boot);
      if (req.url === "/health" && healths++ === 0 && o.lateMs) return void setTimeout(() => res.end(JSON.stringify({ ok: true, name: "hasat", boot: o.boot })), o.lateMs);
      res.end(JSON.stringify({ ok: true, name: "hasat", boot: o.boot }));
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    // the late /health's connection may still be open: close does not wait out its keep-alive
    return { o, hellos, cfg: { port: (s.address() as AddressInfo).port } as Config, close: () => new Promise((r) => (s.close(r), s.closeAllConnections())) };
  }

  it("a daemon that answers late is waited for, never taken for another program", async () => {
    const d = await hasat({ boot: "late1", lateMs: 1500 });
    const t = Date.now();
    await expect(ensureDaemon(d.cfg)).resolves.toBeUndefined();
    expect(Date.now() - t).toBeLessThan(4000); // /health's 1 s, then its next answer: not the 10 s wait for a daemon it started
    await vi.waitFor(() => expect(d.hellos).toEqual(["late1"]));
    await d.close();
  }, 15_000);

  it("says hello once to a daemon, and again to one started since (another boot)", async () => {
    const d = await hasat({ boot: "boot1" });
    await ensureDaemon(d.cfg);
    await vi.waitFor(() => expect(d.hellos).toEqual(["boot1"]));
    await ensureDaemon(d.cfg);
    d.o.boot = "boot2";
    await ensureDaemon(d.cfg);
    await vi.waitFor(() => expect(d.hellos).toEqual(["boot1", "boot2"]));
    await d.close();
  });
});

/** A stand-in daemon: /health answers hasat, /api/<tool> answers {tool} after delayMs. */
async function slowDaemon(delayMs: number) {
  const calls: string[] = [];
  const s = createServer((req, res) => {
    if (req.url === "/health" || req.url === "/api/mcp_hello" || req.url === "/api/mcp_bye") {
      req.resume();
      return void res.end(JSON.stringify({ ok: true, name: "hasat" }));
    }
    calls.push(req.url ?? "");
    req.resume();
    setTimeout(() => res.end(JSON.stringify({ tool: req.url })), delayMs);
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const cfg = { port: (s.address() as AddressInfo).port, token: "t" } as Config;
  return { cfg, calls, close: () => new Promise((r) => s.close(r)) };
}

async function connect(cfg: Config, opts: Parameters<typeof buildServer>[1]) {
  const server = buildServer(cfg, opts);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

describe("withProgress: a notification every few seconds while a long daemon call is pending", () => {
  afterEach(() => vi.useRealTimers());
  const extra = (token?: string | number) => {
    const sent: { method: string; params: { progressToken: string | number; progress: number; message?: string } }[] = [];
    return { sent, extra: { ...(token === undefined ? {} : { _meta: { progressToken: token } }), sendNotification: async (n: never) => void sent.push(n) } };
  };

  it("every 10 s with the client's token: progress counts up, the message says how long, and it stops when the call ends", async () => {
    vi.useFakeTimers();
    const { sent, extra: e } = extra("tok");
    let done!: (v: string) => void;
    const p = withProgress(e, "detect_lists: waiting for the browser", () => new Promise<string>((r) => (done = r)));
    await vi.advanceTimersByTimeAsync(35_000);
    expect(sent.map((n) => n.params.progress)).toEqual([1, 2, 3]);
    expect(sent[0]).toMatchObject({ method: "notifications/progress", params: { progressToken: "tok", message: "detect_lists: waiting for the browser (10 s)" } });
    expect(sent[2].params.message).toContain("(30 s)");
    done("answer");
    expect(await p).toBe("answer");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("no token, no notification; a call that fails clears the timer too", async () => {
    vi.useFakeTimers();
    const { sent, extra: e } = extra();
    const p = withProgress(e, "x", async () => {
      await new Promise((r) => setTimeout(r, 25_000));
      return 1;
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await p).toBe(1);
    expect(sent).toEqual([]);
    const { sent: s2, extra: e2 } = extra(7);
    const failing = withProgress(e2, "x", () => Promise.reject(new Error("boom")));
    await expect(failing).rejects.toThrow("boom");
    expect(vi.getTimerCount()).toBe(0);
    expect(s2).toEqual([]);
  });

  it("a notification that cannot be sent never breaks the call", async () => {
    vi.useFakeTimers();
    const e = { _meta: { progressToken: 1 }, sendNotification: async () => Promise.reject(new Error("closed")) };
    const p = withProgress(e as never, "x", () => new Promise<string>((r) => setTimeout(() => r("ok"), 25_000)));
    await vi.advanceTimersByTimeAsync(26_000);
    expect(await p).toBe("ok");
  });
});

describe("the MCP server's long tools", () => {
  it("detect_lists and capture_api send progress notifications while the daemon works, when the client asked for them; other tools do not", async () => {
    const d = await slowDaemon(150);
    const client = await connect(d.cfg, { progressMs: 25 });
    for (const [name, args] of [["detect_lists", { url: "https://a.test/" }], ["capture_api", { url: "https://a.test/" }]] as const) {
      const got: { progress: number; message?: string }[] = [];
      const r = await client.callTool({ name, arguments: args }, undefined, { onprogress: (p) => got.push(p) });
      expect(JSON.parse((r.content as { text: string }[])[0].text)).toEqual({ tool: `/api/${name}` });
      expect(got.length, name).toBeGreaterThanOrEqual(3);
      expect(got.map((p) => p.progress)).toEqual(got.map((_, i) => i + 1));
      expect(got[0].message).toContain(name);
    }
    const quiet: unknown[] = [];
    await client.callTool({ name: "list_runs", arguments: {} }, undefined, { onprogress: (p) => quiet.push(p) });
    expect(quiet).toEqual([]);
    const noToken = await client.callTool({ name: "detect_lists", arguments: { url: "https://a.test/" } }); // no onprogress: no token, nothing sent
    expect(noToken.isError).toBeFalsy();
    await client.close();
    await d.close();
  });

  it("save_recipe and scrape pass a contacts custom pattern named like a built-in column on to the daemon (it renames it <name>_custom with a warning)", async () => {
    const d = await slowDaemon(0);
    const client = await connect(d.cfg, {});
    const contacts = { customPatterns: [{ name: "mastodon", pattern: "^https://social\\.example/@" }, { name: "pages_scanned", pattern: "x" }] };
    const saved = await client.callTool({ name: "save_recipe", arguments: { name: "C", mode: "contacts", start: { urls: ["https://a.test/"] }, contacts } });
    expect(saved.isError, JSON.stringify(saved.content)).toBeFalsy();
    const scraped = await client.callTool({ name: "scrape", arguments: { mode: "contacts", urls: ["https://a.test/"], contacts } });
    expect(scraped.isError, JSON.stringify(scraped.content)).toBeFalsy();
    expect(d.calls).toEqual(["/api/save_recipe", "/api/scrape"]);
    await client.close();
    await d.close();
  });

  it("a detect_lists candidate's use pasted into scrape or save_recipe reaches the daemon (the MCP schema does not drop it)", async () => {
    const bodies: Record<string, unknown>[] = [];
    const s = createServer((req, res) => {
      if (req.url === "/health" || req.url === "/api/mcp_hello" || req.url === "/api/mcp_bye") {
        req.resume();
        return void res.end(JSON.stringify({ ok: true, name: "hasat" }));
      }
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => (bodies.push(JSON.parse(b)), res.end("{}")));
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const client = await connect({ port: (s.address() as AddressInfo).port, token: "t" } as Config, {});
    const use = { item: "li.b", candidate: 2 };
    await client.callTool({ name: "scrape", arguments: { url: "https://a.test/", use } });
    await client.callTool({ name: "save_recipe", arguments: { name: "L", mode: "list", start: { urls: ["https://a.test/"] }, use } });
    expect(bodies.map((b) => b.use)).toEqual([use, use]);
    const extra = await client.callTool({ name: "scrape", arguments: { url: "https://a.test/", use: { ...use, container: "ul" } } });
    expect(extra.isError).toBe(true); // use is a candidate's use as it is: container is no part of it
    await client.close();
    await new Promise((r) => s.close(r));
  });

  it("the call to the daemon has its own explicit timeout, not the 300 s the HTTP client would give", async () => {
    const d = await slowDaemon(400);
    const client = await connect(d.cfg, { callTimeoutMs: 80 });
    const r = await client.callTool({ name: "list_runs", arguments: {} });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0].text).toMatch(/did not answer within/);
    await client.close();
    await d.close();
  });

  it("tools/list stays under 15k tokens", async () => {
    const client = await connect({ port: 1, token: "t", home: "/tmp" } as Config, {});
    const listed = await client.listTools();
    const json = JSON.stringify(listed);
    const tokens = Math.ceil(json.length / 3.5);
    const stripped = JSON.stringify(listed, (k, v) => (k === "description" ? undefined : v));
    const parts = listed.tools.map((t) => `${t.name} desc=${(t.description ?? "").length} schema=${JSON.stringify(t.inputSchema).length}`).join("\n");
    expect(tokens, `${json.length} chars, without descriptions ${stripped.length} (${Math.ceil(stripped.length / 3.5)} tokens)\n${parts}`).toBeLessThanOrEqual(15_000);
    await client.close();
  });

  it("the daemon call outlasts every hub wait, which stays under it: no silent ceiling at timeout_seconds 120", () => {
    expect(DAEMON_CALL_TIMEOUT_MS).toBeGreaterThan(HUB_WAIT_CAP_MS);
    expect(detectTimeoutMs(120_000)).toBeLessThanOrEqual(HUB_WAIT_CAP_MS);
    expect(captureTimeoutMs(120_000)).toBeLessThanOrEqual(HUB_WAIT_CAP_MS);
    expect(DAEMON_CALL_TIMEOUT_MS).toBeGreaterThan(240_000 + 60_000); // get_run / scrape wait_seconds 240 and a cold start
  });
});

describe("what tools/list tells an agent", () => {
  /** Every description tools/list carries, by path (tool, tool.field, tool.field.sub…), and the server's instructions. */
  async function described() {
    const client = await connect({ port: 1, token: "t", home: "/tmp" } as Config, {});
    const { tools } = await client.listTools();
    const instructions = client.getInstructions() ?? "";
    await client.close();
    const all: [string, string][] = [];
    const walk = (n: unknown, path: string) => {
      if (!n || typeof n !== "object") return;
      for (const [k, v] of Object.entries(n)) {
        if (k === "description" && typeof v === "string") all.push([path, v]);
        else walk(v, k === "properties" ? path : `${path}.${k}`);
      }
    };
    for (const t of tools) {
      all.push([t.name, t.description ?? ""]);
      walk(t.inputSchema, t.name);
    }
    return { all, of: (path: string) => all.find(([p]) => p === path)?.[1] ?? "", instructions };
  }

  it('no description stops mid-sentence: a cut one hides the rest of its rule (max_response_chars "or ≥", where "rating > 6.5 &&", images.exclude "an image under")', async () => {
    const { all } = await described();
    // ponytail: a cut that still reads whole (", merged", "; the run") passes this rule, the next test pins what those lost; add a field there when a trim cuts another
    const cut = ([, d]: [string, string]) => {
      const t = d.trim();
      const open = (a: string, b: string) => t.split(a).length !== t.split(b).length;
      return (
        /[,;:(=—–{[≥≤&|]$|\s\/$|'s$/.test(t) || // also a lone / ("the added / removed /") and a possessive ("over the extension's")
        /\b(a|an|the|or|and|its|their|whose|than|as|to|of|at|every|under|from)$|(?<!\bit )\bis$/i.test(t) || // "already has is", not "as it is"
        open("(", ")") || open("[", "]") || open("{", "}") || (t.match(/"/g) ?? []).length % 2 === 1
      );
    };
    expect(all.filter(cut).map(([p, d]) => `${p}: ${d}`)).toEqual([]);
  });

  it("a description that reads whole still says what the code does: images exclude's sizes, mode join's running run, retry's order, the run after wait_seconds", async () => {
    const { of } = await described();
    expect(of("scrape.images.exclude")).toMatch(/square under 800 px.*under 300 px wide or of unknown width/); // core/images.ts isAvatar, isIcon
    for (const p of ["scrape.base", "save_recipe.base", "save_recipe.join"]) expect(of(p), p).toMatch(/\bwait(ed|s) for\b/); // api.ts sourceRun(…, waiting)
    for (const tool of ["scrape", "run_recipe"]) expect(of(`${tool}.retry_failed_from`), tool).toMatch(/\border\b/);
    expect(of("scrape.wait_seconds")).toMatch(/run (goes on|continues)/);
    // more cuts that read as a sentence ("…, CSS", "…: one", "…: plain numerals"), each with the fact it lost
    const kept: [string, RegExp][] = [
      ["scrape.fields_add", /relative to each list item/],
      ["scrape.pagination.max_pages", /already read/],
      ["save_recipe.pagination.anyOf.0.maxPages", /already read/],
      ["scrape.aggregate", /each fn over/],
      ["scrape.aggregate.last", /a number or an ISO date/], // combine.ts after: numbers as numbers, the rest as text
      ["scrape.join", /recipe_id's last completed run; only mode join waits/], // api.ts sourceRun waits in mode join only
      ["save_recipe.join", /only a join mode recipe waits/],
      ["scrape.max_urls", /other modes ignore it/], // api.ts reads it in json and listUrls only
      ["scrape.contacts.customPatterns", /whole links/],
      ["scrape.shopify.detailPass", /one more request/],
      ["scrape.sort", /plain numerals as numbers, then text, empty cells last/], // view.ts order
      ["export_run.format", /new folder/],
      ["discover_urls.respect_robots", /crawl neither opens nor lists/], // sw/crawl.ts
    ];
    for (const [p, re] of kept) expect(of(p), p).toMatch(re);
  });

  it("a field says what its JSON schema cannot: max_response_chars is 0 or at least 2000 (a refine), max_items counts per mode", async () => {
    const { of } = await described();
    for (const tool of ["scrape", "get_run", "run_recipe", "diff_runs"]) expect(of(`${tool}.max_response_chars`), tool).toMatch(/\b0\b.*\b2000\b/);
    expect(of("scrape.max_items")).toMatch(/URLs.*products.*places/);
  });

  it("a default the schema cannot show is said whole: max_cell_chars spares a contacts run's data and a text run's text unless given, a cleaning object cleans in every mode", async () => {
    const { of } = await described();
    // api.ts spare: only when max_cell_chars is not given (an explicit 500 cuts them too)
    for (const tool of ["scrape", "get_run", "run_recipe", "diff_runs"]) expect(of(`${tool}.max_cell_chars`), tool).toMatch(/default 200, which spares a contacts run's data and a text run's text/);
    expect(of("get_run")).toMatch(/unless it is given, a text run keeps the text column whole/);
    // api.ts defaultCleaning: an object is clean: true with its steps changed, also in shopify, maps, contacts, images and text (default off)
    expect(of("save_recipe.cleaning")).toMatch(/an object cleans as clean: true/);
  });

  it("the rules come with the server, never as a repo path the client cannot open", async () => {
    const { all, instructions } = await described();
    expect(all.filter(([, d]) => d.includes("SKILL.md")).map(([p]) => p)).toEqual([]);
    expect(instructions).toMatch(/_next/);
    expect(instructions).toMatch(/max_urls 3 \(json and a list over urls only\)/); // api.ts reads it there only: a details trial with max_urls 3 visits every URL
    expect(instructions.length).toBeLessThanOrEqual(1000); // a client puts them in every prompt
  });

  it("the skill the instructions send agents to says what a join source still running gives: mode join waits for it, other runs take its last completed run", () => {
    const skill = readFileSync(join(process.cwd(), "skill", "SKILL.md"), "utf8");
    // api.ts sourceRun without waiting: recipe_id is its last completed run, a newer running one is neither waited for nor refused
    expect(skill).not.toMatch(/still running[^.\n]*\brun fails|a source still running is refused/);
    const said = skill.split("\n").filter((l) => l.includes("only a mode join recipe waits for one still running"));
    expect(said).toHaveLength(2); // save_recipe and its join field
    for (const l of said) expect(l).toMatch(/other recipes take the last completed run even while a newer one runs/);
  });

  it("the skill says which cells stay whole as the code does: a contacts run's data and a text run's text, unless max_cell_chars is given (api.ts spare)", () => {
    const skill = readFileSync(join(process.cwd(), "skill", "SKILL.md"), "utf8");
    const said = skill.split("\n").filter((l) => /a contacts run(?:'s `emails`| keeps its emails) and social columns/.test(l));
    expect(said).toHaveLength(4); // the answers section, scrape, get_run and the max_cell_chars field
    for (const l of said) expect(l).toMatch(/and a text run(?:'s `text`| its text)/);
  });
});
