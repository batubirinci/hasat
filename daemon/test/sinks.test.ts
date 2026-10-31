import { createHmac, createVerify, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sinkDef } from "../src/config";
import { DeliveredWithWarning, deliver, deliverAll, slug, toImagesDir, toPostgres, toSheets, type SinkTarget } from "../src/sinks";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ i: String(i), name: `n${i}` }));
const target = (n = 2): SinkTarget => ({ runId: "run-1", rows: rows(n), exportsDir: join(mkdtempSync(join(tmpdir(), "s61-sink-")), "exports"), base: "laptops", spec: { mode: "list" } });

// a local webhook receiver
const got: { headers: IncomingHttpHeaders; body: string }[] = [];
let status = 204;
let url = "";
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    got.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
    res.writeHead(status).end();
  });
});
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook?k=v`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("file sinks", () => {
  it("write timestamped files into the exports dir and never overwrite", async () => {
    const t = target();
    const a = await deliver({ type: "csv" }, t);
    await new Promise((r) => setTimeout(r, 5));
    const b = await deliver({ type: "csv" }, t);
    expect(a).not.toBe(b);
    expect(readdirSync(t.exportsDir).filter((f) => /^laptops-.*\.csv$/.test(f))).toHaveLength(2);
    expect(readFileSync(a, "utf8")).toContain("n1");
  });

  it("sqlite appends each run once to <recipe>.db and refuses a symlink", async () => {
    const t = target();
    const file = await deliver({ type: "sqlite" }, t);
    await deliver({ type: "sqlite" }, t); // the same run again: nothing twice
    await deliver({ type: "sqlite" }, { ...t, runId: "run-2" });
    const db = new DatabaseSync(file);
    expect(db.prepare("SELECT run_id, count(*) AS n FROM rows GROUP BY run_id ORDER BY run_id").all()).toEqual([
      { run_id: "run-1", n: 2 },
      { run_id: "run-2", n: 2 },
    ]);
    db.close();
    const victim = join(t.exportsDir, "..", "victim.db");
    writeFileSync(victim, "");
    symlinkSync(victim, join(t.exportsDir, "evil.db"));
    await expect(deliver({ type: "sqlite" }, { ...t, base: "evil" })).rejects.toThrow(/regular file/);
  });

  it("a run whose columns were renamed is no problem for the sinks that hold whole rows: each keeps its own keys, nothing is blanked", async () => {
    const t = { ...target(), rows: [{ number: "1", td: "x" }] };
    const renamed = { ...t, runId: "run-2", rows: [{ population: "1", location: "x" }] };
    // sqlite: the row is one JSON text, whatever its keys
    const file = await deliver({ type: "sqlite" }, t);
    await deliver({ type: "sqlite" }, renamed);
    const db = new DatabaseSync(file);
    expect(db.prepare("SELECT run_id, data FROM rows ORDER BY run_id").all()).toEqual([
      { run_id: "run-1", data: '{"number":"1","td":"x"}' },
      { run_id: "run-2", data: '{"population":"1","location":"x"}' },
    ]);
    db.close();
    // csv: every delivery is a new file with the run's own header, an existing file is never extended (it would fail, not mix)
    const a = await deliver({ type: "csv" }, t);
    await new Promise((r) => setTimeout(r, 5)); // the file name carries the time
    const b = await deliver({ type: "csv" }, renamed);
    expect(readFileSync(a, "utf8")).toContain("number,td");
    expect(readFileSync(b, "utf8")).toContain("population,location");
  });

  it("slug keeps file names plain", () => {
    expect(slug("Laptops / Deals ../x")).toBe("laptops-deals-x");
    expect(slug("…")).toBe("run");
  });
});

describe("webhook sink", () => {
  it("posts batches of ≤500 rows signed with HMAC-SHA256 of timestamp.body; the secret itself is never sent", async () => {
    got.length = 0;
    const now = Math.floor(Date.now() / 1000);
    expect(await deliver({ type: "webhook", url, secret: "s3cret" }, target(1001))).toBe(`1001 rows → ${new URL(url).origin}`);
    expect(got.map((g) => JSON.parse(g.body).rows.length)).toEqual([500, 500, 1]);
    for (const g of got) {
      const ts = String(g.headers["x-hasat-timestamp"]);
      expect(Math.abs(Number(ts) - now)).toBeLessThan(60);
      expect(g.headers["x-hasat-signature"]).toBe(`sha256=${createHmac("sha256", "s3cret").update(`${ts}.${g.body}`).digest("hex")}`);
      expect(JSON.stringify(g)).not.toContain("s3cret");
    }
    expect(JSON.parse(got[2].body)).toMatchObject({ run_id: "run-1", offset: 1000, total: 1001 });
  });

  it("fails on a non-2xx answer; deliverAll records it and still delivers the other sinks", async () => {
    status = 500;
    const t = target();
    const errors = await deliverAll({ hook: { type: "webhook", url } }, ["hook", "missing", "constructor", { type: "json" }], t);
    status = 204;
    expect(errors).toEqual(["hook: HTTP 500 at offset 0", 'missing: no sink named "missing" in ~/.hasat/config.json', 'constructor: no sink named "constructor" in ~/.hasat/config.json']);
    expect(readdirSync(t.exportsDir).some((f) => f.endsWith(".json"))).toBe(true);
  });
});

describe("postgres sink", () => {
  it("creates the table and inserts parameterized batches of ≤500, idempotently", async () => {
    const queries: { text: string; values?: unknown[] }[] = [];
    let ended = 0;
    const connect = async (u: string) => {
      expect(u).toBe("postgres://u:p@db.test/x");
      return { query: async (text: string, values?: unknown[]) => void queries.push({ text, values }), end: async () => void ended++ };
    };
    const evil = { name: "x'); DROP TABLE t; --" };
    const t = { ...target(), rows: [evil, ...rows(500)] };
    expect(await toPostgres({ url: "postgres://u:p@db.test/x", table: "public.items" }, t, connect)).toBe("501 rows → public.items");
    expect(queries).toHaveLength(3);
    expect(queries[0].text).toMatch(/^CREATE TABLE IF NOT EXISTS "public"\."items" \(.*data JSONB.*UNIQUE \(run_id, idx\)\)$/);
    expect(queries[1].text).toMatch(/^INSERT INTO "public"\."items" \(run_id, idx, data\) VALUES \(\$1, \$2, \$3\), .* ON CONFLICT \(run_id, idx\) DO NOTHING$/);
    expect(queries[1].text).not.toContain("DROP");
    expect(queries[1].values!.slice(0, 3)).toEqual(["run-1", 0, JSON.stringify(evil)]);
    expect(queries[2].values).toEqual(["run-1", 500, JSON.stringify(rows(500)[499])]);
    expect(ended).toBe(1);
  });

  it("config accepts only a plain [schema.]table name", () => {
    expect(sinkDef.safeParse({ type: "postgres", url: "postgres://x", table: 'a"; drop' }).success).toBe(false);
    expect(sinkDef.safeParse({ type: "postgres", url: "postgres://x", table: "public.items" }).success).toBe(true);
  });
});

describe("sheets sink", () => {
  it("a broken service-account file is named, its text never quoted", async () => {
    const keyFile = join(mkdtempSync(join(tmpdir(), "s61-sa-")), "sa.json");
    writeFileSync(keyFile, '{"private_key": "-----BEGIN SECRETKEY');
    const err = await toSheets({ serviceAccountFile: keyFile, spreadsheetId: "sheet_id_123", sheet: "Data" }, target()).catch((e: Error) => e.message);
    expect(err).toBe("service account file is not valid JSON");
  });

  /**
   * a fake Google: token endpoint, the sheet's properties, batchUpdate (appendDimension), values get / put (header cells) / append.
   * `header` is the sheet's first row. Like the real API a put beyond the grid is a 400 (append and appendDimension grow it); a sheet
   * starts with 26 columns. `slow`: the header read waits (two deliveries then overlap); `clobber`: another writer takes the cell of
   * the first header put; `noGrow`: batchUpdate is refused.
   */
  async function fakeSheets(header: string[] = [], opts: { slow?: number; clobber?: boolean; noGrow?: boolean; sheet?: string; rival?: boolean; columnCount?: number; rewrite?: string[]; rivalFirst?: string[][]; failReadBack?: boolean; rowsBelow?: number } = {}) {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const sheet = opts.sheet ?? "Data";
    const state = { header, rows: opts.rowsBelow ?? (header.length ? 1 : 0), columnCount: opts.columnCount ?? 26, grows: [] as number[], appended: [] as string[][][], headerWrites: [] as { range: string; values: string[][] }[], clobbered: false, ranges: [] as string[], rivaled: false };
    const colIndex = (letters: string) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
    const fake = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
        res.setHeader("content-type", "application/json");
        if (path === "/token") {
          const [h, c, sig] = (new URLSearchParams(body).get("assertion") ?? "").split(".");
          const signed = createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(sig, "base64url"));
          const claims = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
          if (!signed || claims.iss !== "bot@p.iam.gserviceaccount.com" || claims.scope !== "https://www.googleapis.com/auth/spreadsheets") return void res.writeHead(401).end("{}");
          return void res.end(JSON.stringify({ access_token: "tok" }));
        }
        if (req.headers.authorization !== "Bearer tok") return void res.writeHead(401).end("{}");
        if (path === "/v4/spreadsheets/sheet_id_123") {
          if (opts.rival && !state.rivaled) {
            state.rivaled = true;
            state.header = [...state.header, "rival"]; // another writer adds a column while this delivery gets its sheet ready
          }
          return void res.end(JSON.stringify({ sheets: [{ properties: { sheetId: 7, title: sheet, gridProperties: { columnCount: state.columnCount } } }] }));
        }
        if (path === "/v4/spreadsheets/sheet_id_123:batchUpdate") {
          const r = (JSON.parse(body).requests as { appendDimension: { sheetId: number; dimension: string; length: number } }[])[0].appendDimension;
          if (opts.noGrow || r.sheetId !== 7 || r.dimension !== "COLUMNS") return void res.writeHead(400).end("{}");
          state.columnCount += r.length;
          state.grows.push(r.length);
          return void res.end("{}");
        }
        const values = /^\/v4\/spreadsheets\/sheet_id_123\/values\/(.*)$/.exec(path);
        if (values) {
          // like the real API, a name that is not quoted when it needs to be is a range it cannot parse: the sink always quotes
          const a1 = /^'((?:[^']|'')*)'!(.+)$/.exec(values[1]);
          state.ranges.push(values[1]);
          if (!a1 || a1[1].replace(/''/g, "'") !== sheet) return void res.writeHead(400).end(JSON.stringify({ error: { message: "Unable to parse range" } }));
          const cells = a1[2];
          if (cells === "1:1") {
            if (opts.failReadBack && state.appended.length) return void res.writeHead(500).end("{}");
            const answer = JSON.stringify(state.header.length ? { values: [state.header] } : {});
            return void (opts.slow ? setTimeout(() => res.end(answer), opts.slow) : res.end(answer));
          }
          const put = /^([A-Z]+)1$/.exec(cells);
          if (req.method === "PUT" && put) {
            let given = JSON.parse(body).values as string[][];
            const start = colIndex(put[1]);
            if (start + given[0].length - 1 > state.columnCount) return void res.writeHead(400).end(JSON.stringify({ error: { message: "Range exceeds grid limits" } }));
            if (opts.clobber && !state.clobbered) {
              state.clobbered = true;
              given = [["taken_by_another"]]; // another process won the cell
            }
            state.headerWrites.push({ range: put[1] + "1", values: given });
            state.header = [...state.header.slice(0, start - 1), ...given[0]];
            return void res.end("{}");
          }
          if (cells === "A1:append") {
            const given = JSON.parse(body).values as string[][];
            if (opts.rivalFirst && !state.appended.length) {
              // another writer that also found the sheet empty appends its header and rows just before ours
              if (!state.header.length) state.header = opts.rivalFirst[0];
              state.rows += opts.rivalFirst.length;
            }
            if (!state.header.length && !opts.rowsBelow) state.header = given[0]; // rows further down: the append goes after them, row 1 stays empty
            state.columnCount = Math.max(state.columnCount, ...given.map((v) => v.length)); // append grows the grid
            state.appended.push(given);
            const start = state.rows + 1;
            state.rows += given.length;
            if (opts.rewrite) state.header = opts.rewrite; // another writer (a second Hasat, a person) writes row 1 between our append and our read-back
            return void res.end(JSON.stringify({ updates: { updatedRange: `'${sheet.replace(/'/g, "''")}'!A${start}:Z${state.rows}`, updatedRows: given.length } }));
          }
        }
        res.writeHead(404).end("{}");
      });
    });
    await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
    const api = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
    const keyFile = join(mkdtempSync(join(tmpdir(), "s61-sa-")), "sa.json");
    writeFileSync(keyFile, JSON.stringify({ client_email: "bot@p.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }), token_uri: `${api}/token` }));
    return { api, state, def: { serviceAccountFile: keyFile, spreadsheetId: "sheet_id_123", sheet }, close: () => new Promise<void>((r) => fake.close(() => r())) };
  }
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

  it("signs a service-account JWT, writes the header once, appends a later run's new columns to it and its rows by the merged header", async () => {
    const f = await fakeSheets();
    const log = quiet();
    try {
      expect(await toSheets(f.def, { ...target(), rows: [{ a: "1", b: "=2" }] }, f.api)).toBe("1 rows → sheet Data");
      expect(log).not.toHaveBeenCalled();
      // the next run has the columns in another order and one more: c is appended to the header, never dropped
      expect(await toSheets(f.def, { ...target(), rows: [{ b: "3", a: "4", c: "new" }] }, f.api)).toBe("1 rows → sheet Data (columns added to the header: c)");
      expect(f.state.appended).toEqual([[["a", "b"], ["1", "=2"]], [["4", "3", "new"]]]);
      expect(f.state.headerWrites).toEqual([{ range: "C1", values: [["c"]] }]);
      expect(f.state.header).toEqual(["a", "b", "c"]);
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0][0]).toMatch(/sheet Data.*added.*\bc\b/);
    } finally {
      log.mockRestore();
      await f.close();
    }
  });

  it("columns a run renamed are added next to the old ones: nothing is renamed, deleted or written blank into the wrong column", async () => {
    const old = ["number", "td", "number_2", "date"]; // a saved auto recipe's first runs
    const f = await fakeSheets(old);
    const log = quiet();
    try {
      const msg = await toSheets(f.def, { ...target(), rows: [{ population: "1,429", location: "India", of_world: "17.8%", date: "1 Jul 2023" }] }, f.api);
      expect(msg).toBe("1 rows → sheet Data (columns added to the header: population, location, of_world)");
      expect(f.state.header).toEqual([...old, "population", "location", "of_world"]);
      expect(f.state.appended).toEqual([[["", "", "", "1 Jul 2023", "1,429", "India", "17.8%"]]]); // old columns blank for this run, the shared one kept
      expect(f.state.headerWrites).toEqual([{ range: "E1", values: [["population", "location", "of_world"]] }]);
    } finally {
      log.mockRestore();
      await f.close();
    }
  });

  it("a sheet of 26 columns is grown before the header takes a 27th (a put beyond the grid is a 400); the rows follow the header", async () => {
    const wide = Array.from({ length: 26 }, (_, i) => `c${i}`);
    const f = await fakeSheets(wide);
    const log = quiet();
    try {
      const msg = await toSheets(f.def, { ...target(), rows: [{ c0: "x", extra: "y", more: "z" }] }, f.api);
      expect(msg).toBe("1 rows → sheet Data (columns added to the header: extra, more)");
      expect(f.state.grows).toEqual([2]); // two more columns, to 28
      expect(f.state.headerWrites).toEqual([{ range: "AA1", values: [["extra", "more"]] }]);
      expect(f.state.appended[0][0].slice(0, 1).concat(f.state.appended[0][0].slice(-2))).toEqual(["x", "y", "z"]);
    } finally {
      log.mockRestore();
      await f.close();
    }
  });

  it("when the sheet cannot be grown the rows are still delivered, by the old header, and the answer names the columns left out", async () => {
    const wide = Array.from({ length: 26 }, (_, i) => `c${i}`);
    const f = await fakeSheets(wide, { noGrow: true });
    const log = quiet();
    try {
      const msg = await toSheets(f.def, { ...target(), rows: [{ c0: "x", c25: "last", extra: "y" }] }, f.api);
      expect(msg).toMatch(/^1 rows → sheet Data \(columns not written, the header could not take them: extra \(growing the sheet failed: HTTP 400\)\)$/);
      expect(f.state.header).toEqual(wide); // untouched
      expect(f.state.appended).toHaveLength(1);
      expect(f.state.appended[0][0]).toHaveLength(26);
      expect(f.state.appended[0][0][0]).toBe("x");
      expect(f.state.appended[0][0][25]).toBe("last");
      expect(log.mock.calls.some((c) => /extra.*not written/.test(String(c[0])))).toBe(true);
    } finally {
      log.mockRestore();
      await f.close();
    }
  });

  it("two deliveries at once that add different columns do not share a header cell: one after the other, each by the merged header", async () => {
    const f = await fakeSheets(["id"], { slow: 40 });
    const log = quiet();
    try {
      await Promise.all([toSheets(f.def, { ...target(), rows: [{ id: "1", alpha: "a" }] }, f.api), toSheets(f.def, { ...target(), rows: [{ id: "2", beta: "b" }] }, f.api)]);
      expect(f.state.header).toEqual(["id", "alpha", "beta"]);
      expect(f.state.headerWrites.map((w) => w.range)).toEqual(["B1", "C1"]);
      expect(f.state.appended).toEqual([[["1", "a"]], [["2", "", "b"]]]); // the first by the header it had, the second by the merged one
    } finally {
      log.mockRestore();
      await f.close();
    }
  });

  it("a header cell another process took first is read back and the column goes in the next free cell", async () => {
    const f = await fakeSheets(["id"], { clobber: true });
    const log = quiet();
    try {
      const msg = await toSheets(f.def, { ...target(), rows: [{ id: "1", alpha: "a" }] }, f.api);
      expect(f.state.header).toEqual(["id", "taken_by_another", "alpha"]);
      expect(f.state.appended).toEqual([[["1", "", "a"]]]); // alpha in alpha's column, the other writer's column blank
      expect(msg).toBe("1 rows → sheet Data (columns added to the header: alpha)");
    } finally {
      log.mockRestore();
      await f.close();
    }
  });

  it("the sheet's name is always quoted in a range: spaces, quotes, digits only, A1, !", async () => {
    for (const sheet of ["Data", "Q3 'Draft'", "2024", "Q1", "A1", "Sales!2024", "it's"]) {
      const f = await fakeSheets(["id"], { sheet });
      const log = quiet();
      try {
        const msg = await toSheets(f.def, { ...target(), rows: [{ id: "1", extra: "e" }] }, f.api);
        expect(msg, sheet).toBe(`1 rows → sheet ${sheet} (columns added to the header: extra)`);
        const quoted = `'${sheet.replace(/'/g, "''")}'!`;
        expect(f.state.ranges.length, sheet).toBeGreaterThanOrEqual(4); // header read, read before the write, the write, the read back, the append
        expect(f.state.ranges.every((r) => r.startsWith(quoted)), `${sheet}: ${f.state.ranges.join(" | ")}`).toBe(true);
        expect(f.state.headerWrites, sheet).toEqual([{ range: "B1", values: [["extra"]] }]);
        expect(f.state.appended, sheet).toEqual([[["1", "e"]]]);
      } finally {
        log.mockRestore();
        await f.close();
      }
    }
  });

  it("the header is read again right before the write: a column another writer added meanwhile is merged, not written over", async () => {
    const f = await fakeSheets(["id"], { rival: true });
    const log = quiet();
    try {
      const msg = await toSheets(f.def, { ...target(), rows: [{ id: "1", alpha: "a" }] }, f.api);
      expect(f.state.header).toEqual(["id", "rival", "alpha"]);
      expect(f.state.headerWrites).toEqual([{ range: "C1", values: [["alpha"]] }]); // one write, in the next free cell
      expect(f.state.appended).toEqual([[["1", "", "a"]]]);
      expect(msg).toBe("1 rows → sheet Data (columns added to the header: alpha)");
    } finally {
      log.mockRestore();
      await f.close();
    }
  });

  it("a name that is twice in the header gets the value in its first column only, the later one stays blank", async () => {
    const f = await fakeSheets(["a", "", "a", "c"]);
    const log = quiet();
    try {
      await toSheets(f.def, { ...target(), rows: [{ a: "1", c: "3" }] }, f.api);
      expect(f.state.appended).toEqual([[["1", "", "", "3"]]]);
    } finally {
      log.mockRestore();
      await f.close();
    }
  });

  it("past the 18,278 columns of a Google sheet the answer says so, and the rows are delivered by the header it has", async () => {
    const full = Array.from({ length: 18_278 }, (_, i) => `c${i}`);
    const f = await fakeSheets(full, { columnCount: 18_278 });
    const log = quiet();
    try {
      const msg = await toSheets(f.def, { ...target(), rows: [{ c0: "x", extra: "y" }] }, f.api);
      expect(msg).toBe("1 rows → sheet Data (columns not written, the header could not take them: extra (a Google sheet has 18,278 columns at most, ZZZ))");
      expect(f.state.grows).toEqual([]);
      expect(f.state.headerWrites).toEqual([]);
      expect(f.state.appended[0][0]).toHaveLength(18_278);
      // an empty sheet and a run with more columns than that: an error that names the cap, not a bare HTTP 400
      const empty = await fakeSheets([]);
      const wide = Object.fromEntries(Array.from({ length: 18_279 }, (_, i) => [`k${i}`, "v"]));
      await expect(toSheets(empty.def, { ...target(), rows: [wide] }, empty.api)).rejects.toThrow("the run has 18279 columns, a Google sheet has 18,278 columns at most, ZZZ");
      await empty.close();
    } finally {
      log.mockRestore();
      await f.close();
    }
  });

  it("row 1 rewritten by another writer between the append and the read-back: the answer and the log say which columns moved, and the delivery is an error for the run", async () => {
    const f = await fakeSheets(["id", "alpha"], { rewrite: ["id", "price", "alpha"] });
    const log = quiet();
    try {
      const why = 'the sheet\'s header changed while delivering: column B is now "price" (Hasat wrote "alpha") — the 2 rows just written follow the header Hasat wrote (they are in the sheet: do not deliver them again)';
      const t = { ...target(), rows: [{ id: "1", alpha: "a" }, { id: "2", alpha: "b" }] };
      const e = await toSheets(f.def, t, f.api).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(DeliveredWithWarning); // an Error: deliverAll puts it in the run's sink_errors; export_run answers it as its result
      expect(e).toBeInstanceOf(Error);
      expect((e as Error).message).toBe(`2 rows → sheet Data (${why})`);
      expect(f.state.appended).toEqual([[["1", "a"], ["2", "b"]]]); // written once, by the header Hasat had
      expect(log.mock.calls.map((c) => String(c[0]))).toEqual([`hasat: sheet Data: ${why}`]);
    } finally {
      log.mockRestore();
      await f.close();
    }
  });

  it("a cell this run never wrote is not its business: another column changed, or the later copy of a name that is twice in the header", async () => {
    for (const [header, rewrite] of [
      [["id", "alpha", "other"], ["id", "alpha", "renamed"]],
      [["id", "alpha", "alpha"], ["id", "alpha", "beta"]],
    ]) {
      const f = await fakeSheets(header, { rewrite });
      try {
        expect(await toSheets(f.def, { ...target(), rows: [{ id: "1", alpha: "a" }] }, f.api), rewrite.join()).toBe("1 rows → sheet Data");
      } finally {
        await f.close();
      }
    }
  });

  it("an empty sheet that another writer gave the same header at the same time: Hasat's header row became a data row, said so", async () => {
    const f = await fakeSheets([], { rivalFirst: [["id", "alpha"], ["9", "z"]] });
    const log = quiet();
    try {
      const e = await toSheets(f.def, { ...target(), rows: [{ id: "1", alpha: "a" }] }, f.api).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(DeliveredWithWarning);
      expect((e as Error).message).toBe(
        "1 rows → sheet Data (the sheet's header changed while delivering: another writer created the header at the same time — the header row Hasat appended is row 3, a data row now — the 1 rows just written follow the header Hasat wrote (they are in the sheet: do not deliver them again))",
      );
    } finally {
      log.mockRestore();
      await f.close();
    }
  });

  it("…and with another header: both are said", async () => {
    const f = await fakeSheets([], { rivalFirst: [["name", "url"]] });
    const log = quiet();
    try {
      await expect(toSheets(f.def, { ...target(), rows: [{ id: "1", alpha: "a" }] }, f.api)).rejects.toThrow(
        'the sheet\'s header changed while delivering: column A is now "name" (Hasat wrote "id"), column B is now "url" (Hasat wrote "alpha"); another writer created the header at the same time — the header row Hasat appended is row 2, a data row now — the 1 rows just written',
      );
    } finally {
      log.mockRestore();
      await f.close();
    }
  });

  it("a read-back that fails is a warning like a changed header: logged, and on the run (sink_errors) as well as in export_run's answer", async () => {
    const f = await fakeSheets(["id", "alpha"], { failReadBack: true });
    const log = quiet();
    try {
      const why =
        "row 1 could not be read back after the write (reading the header row failed: HTTP 500): not checked for another writer — the 1 rows just written follow the header Hasat wrote (they are in the sheet: do not deliver them again)";
      const e = await toSheets(f.def, { ...target(), rows: [{ id: "1", alpha: "a" }] }, f.api).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(DeliveredWithWarning);
      expect((e as Error).message).toBe(`1 rows → sheet Data (${why})`);
      expect(log.mock.calls.map((c) => String(c[0]))).toEqual([`hasat: sheet Data: ${why}`]);
    } finally {
      await f.close();
    }
    // a recipe's or schedule's delivery (deliverAll, Google's address routed to a fresh fake): the run's sink_errors get it
    const g = await fakeSheets(["id", "alpha"], { failReadBack: true });
    const real = globalThis.fetch;
    const routed = vi.spyOn(globalThis, "fetch").mockImplementation((u, init) => real(String(u).replace("https://sheets.googleapis.com", g.api), init));
    try {
      const why =
        "row 1 could not be read back after the write (reading the header row failed: HTTP 500): not checked for another writer — the 1 rows just written follow the header Hasat wrote (they are in the sheet: do not deliver them again)";
      expect(await deliverAll({ sheet: { type: "sheets", ...g.def } }, ["sheet"], { ...target(), rows: [{ id: "2", alpha: "b" }] })).toEqual([`sheet: 1 rows → sheet Data (${why})`]);
    } finally {
      routed.mockRestore();
      log.mockRestore();
      await g.close();
    }
  });

  it("where the append landed is read after the LAST ! of the range: a sheet named Data!B2 is no header created twice", async () => {
    const f = await fakeSheets([], { sheet: "Data!B2" });
    try {
      expect(await toSheets(f.def, { ...target(), rows: [{ id: "1" }] }, f.api)).toBe("1 rows → sheet Data!B2");
      expect(f.state.ranges.some((r) => r.startsWith("'Data!B2'!"))).toBe(true);
    } finally {
      await f.close();
    }
  });

  it("a sheet whose row 1 is empty but has rows further down: the header row went after them — said as that, not as another writer", async () => {
    const f = await fakeSheets([], { rowsBelow: 5 });
    const log = quiet();
    try {
      await expect(toSheets(f.def, { ...target(), rows: [{ id: "1" }] }, f.api)).rejects.toThrow(
        new Error(
          "1 rows → sheet Data (row 1 was empty but the sheet has rows further down: the header row Hasat appended is row 6, after them, and row 1 is still empty — the 1 rows just written follow the header Hasat wrote (they are in the sheet: do not deliver them again))",
        ),
      );
    } finally {
      log.mockRestore();
      await f.close();
    }
  });

  it("a header that only grew to the right after our write is no conflict: the rows still sit under their names", async () => {
    const f = await fakeSheets(["id", "alpha"], { rewrite: ["id", "alpha", "later"] });
    try {
      expect(await toSheets(f.def, { ...target(), rows: [{ id: "1", alpha: "a" }] }, f.api)).toBe("1 rows → sheet Data");
    } finally {
      await f.close();
    }
  });

  it("the added columns are listed ten at most in the log and the answer, control characters out of a name from a page", async () => {
    const f = await fakeSheets(["id"]);
    const log = quiet();
    try {
      const row: Record<string, string> = { id: "1" };
      for (let i = 0; i < 14; i++) row[`col${i}${i === 0 ? "\u001b[31m\n" : ""}`] = "v";
      const msg = await toSheets(f.def, { ...target(), rows: [row] }, f.api);
      expect(msg).toMatch(/\(columns added to the header: col0 \[31m, col1, .*, col9 and 4 more\)$/);
      expect(msg).not.toMatch(/[\u0000-\u001f]/);
      expect(String(log.mock.calls[0][0])).not.toMatch(/[\u0000-\u001f]/);
      expect(String(log.mock.calls[0][0])).toMatch(/and 4 more/);
      expect(f.state.header).toHaveLength(15); // the header itself got every column, with the name as it is
    } finally {
      log.mockRestore();
      await f.close();
    }
  });
});

describe("images_dir sink", () => {
  const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const hits: string[] = [];
  const images = createServer((req, res) => {
    hits.push(req.url ?? "");
    if (req.url === "/moved") return void res.writeHead(302, { location: "/img/a.png" }).end();
    if (req.url?.startsWith("/img/")) return void res.writeHead(200, { "content-type": "image/png" }).end(PNG);
    if (req.url === "/page.png") return void res.writeHead(200, { "content-type": "text/html" }).end("<html>");
    res.writeHead(404).end();
  });
  let base = "";
  beforeAll(async () => {
    await new Promise<void>((r) => images.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(images.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => images.close(() => r())));

  const run = (spec: SinkTarget["spec"] = { mode: "images", urls: [`${base}/p`] }) => ({ ...target(), spec });

  it("downloads the url column into a new folder, named by the template; redirects followed", async () => {
    const t = { ...run(), rows: [{ url: `${base}/img/a.png`, page: `${base}/p`, alt: "Red shoe" }, { url: `${base}/moved`, page: `${base}/p`, alt: "again" }, { url: "javascript:x", page: "", alt: "" }] };
    const r = await deliver({ type: "images_dir", template: "{index}-{alt}" }, t);
    const dir = r.split(" → ")[1];
    expect(r).toBe(`2 images → ${dir}`);
    expect(dir).toMatch(/laptops-images-[\d-TZ]+$/);
    expect(readdirSync(dir).sort()).toEqual(["1-Red_shoe.png", "2-again.png"]);
    expect(readFileSync(join(dir, "1-Red_shoe.png"))).toEqual(PNG);
  });

  it("only for images runs", async () => {
    const rows = [{ url: `${base}/img/a.png`, page: `${base}/p` }];
    for (const mode of ["api", "list", undefined]) await expect(deliver({ type: "images_dir" }, { ...run({ mode, urls: [`${base}/p`] }), rows })).rejects.toThrow(/images run/);
  });

  it("private addresses only when the run's own start URL is private — never because of a row's page column", async () => {
    hits.length = 0;
    const rows = [{ url: `${base}/img/a.png`, page: `${base}/` }]; // a hostile API row claiming a local page
    await expect(toImagesDir({}, { ...run({ mode: "images", urls: ["https://public.example/p"] }), rows })).rejects.toThrow(/no image could be saved \(skipped: private address 127\.0\.0\.1 was blocked for safety\)/);
    expect(hits).toEqual([]);
    const some = await toImagesDir({}, { ...run(), rows: [{ url: `${base}/img/b.png`, page: "https://public.example/" }, { url: `${base}/gone.png`, page: `${base}/` }] });
    expect(some.result).toMatch(/^1 images → .* \(1 failed, e\.g\. .*HTTP 404\)$/);
  });

  it("a response that is not an image is not saved", async () => {
    const { result, path } = await toImagesDir({}, { ...run(), rows: [{ url: `${base}/img/a.png` }, { url: `${base}/page.png` }] });
    expect(result).toMatch(/\(1 failed, e\.g\. .*not an image \(text\/html\)\)$/);
    expect(readdirSync(path)).toEqual(["1-a.png"]);
  });

  it("names that repeat (a long alt cut at 120 chars) get -<index> before the extension", async () => {
    const alt = "x".repeat(200);
    const r = await toImagesDir({ template: "{alt}" }, { ...run(), rows: [1, 2, 3].map(() => ({ url: `${base}/img/a.png`, alt })) });
    expect(r.result).toMatch(/^3 images → /);
    expect(readdirSync(r.path).sort()).toEqual([`${"x".repeat(120)}-2.png`, `${"x".repeat(120)}-3.png`, `${"x".repeat(120)}.png`]);
  });

  it("stops at the size and time budget and reports what it skipped", async () => {
    const rows = [1, 2, 3].map((i) => ({ url: `${base}/img/${i}.png` }));
    expect((await toImagesDir({}, { ...run(), rows }, { concurrency: 1, deadlineMs: 60_000, maxBytes: PNG.length })).result).toMatch(/^1 images → .* \(2 skipped: over the time or size budget\)$/);
    await expect(toImagesDir({}, { ...run(), rows }, { concurrency: 4, deadlineMs: 0, maxBytes: 1e9 })).rejects.toThrow(/no image could be saved \(3 skipped: over the time or size budget\)/);
  });

  it("is a config sink without secrets", () => {
    expect(sinkDef.parse({ type: "images_dir", template: "{index}" })).toEqual({ type: "images_dir", template: "{index}" });
    expect(() => sinkDef.parse({ type: "images_dir", path: "/etc" })).toThrow();
  });
});
