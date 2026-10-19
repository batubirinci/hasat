import { createHmac, createVerify, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sinkDef } from "../src/config";
import { deliver, deliverAll, slug, toImagesDir, toPostgres, toSheets, type SinkTarget } from "../src/sinks";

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
      const ts = String(g.headers["x-scraper61-timestamp"]);
      expect(Math.abs(Number(ts) - now)).toBeLessThan(60);
      expect(g.headers["x-scraper61-signature"]).toBe(`sha256=${createHmac("sha256", "s3cret").update(`${ts}.${g.body}`).digest("hex")}`);
      expect(JSON.stringify(g)).not.toContain("s3cret");
    }
    expect(JSON.parse(got[2].body)).toMatchObject({ run_id: "run-1", offset: 1000, total: 1001 });
  });

  it("fails on a non-2xx answer; deliverAll records it and still delivers the other sinks", async () => {
    status = 500;
    const t = target();
    const errors = await deliverAll({ hook: { type: "webhook", url } }, ["hook", "missing", "constructor", { type: "json" }], t);
    status = 204;
    expect(errors).toEqual(["hook: HTTP 500 at offset 0", 'missing: no sink named "missing" in ~/.scraper61/config.json', 'constructor: no sink named "constructor" in ~/.scraper61/config.json']);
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

  it("signs a service-account JWT, writes the header once and appends rows in the sheet's column order", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    let header: string[] = [];
    const appended: string[][][] = [];
    // a fake Google: token endpoint + values get/append
    const fake = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
        res.setHeader("content-type", "application/json");
        if (path === "/token") {
          const [h, c, s] = (new URLSearchParams(body).get("assertion") ?? "").split(".");
          const signed = createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(s, "base64url"));
          const claims = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
          if (!signed || claims.iss !== "bot@p.iam.gserviceaccount.com" || claims.scope !== "https://www.googleapis.com/auth/spreadsheets") return void res.writeHead(401).end("{}");
          return void res.end(JSON.stringify({ access_token: "tok" }));
        }
        if (req.headers.authorization !== "Bearer tok") return void res.writeHead(401).end("{}");
        if (path === "/v4/spreadsheets/sheet_id_123/values/Data!1:1") return void res.end(JSON.stringify(header.length ? { values: [header] } : {}));
        if (path === "/v4/spreadsheets/sheet_id_123/values/Data!A1:append") {
          const values = JSON.parse(body).values as string[][];
          if (!header.length) header = values[0];
          appended.push(values);
          return void res.end("{}");
        }
        res.writeHead(404).end("{}");
      });
    });
    await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
    const api = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
    const keyFile = join(mkdtempSync(join(tmpdir(), "s61-sa-")), "sa.json");
    writeFileSync(keyFile, JSON.stringify({ client_email: "bot@p.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }), token_uri: `${api}/token` }));
    const def = { serviceAccountFile: keyFile, spreadsheetId: "sheet_id_123", sheet: "Data" };
    try {
      expect(await toSheets(def, { ...target(), rows: [{ a: "1", b: "=2" }] }, api)).toBe("1 rows → sheet Data");
      await toSheets(def, { ...target(), rows: [{ b: "3", a: "4", c: "new" }] }, api);
      expect(appended).toEqual([[["a", "b"], ["1", "=2"]], [["4", "3"]]]);
    } finally {
      await new Promise<void>((r) => fake.close(() => r()));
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
    await expect(toImagesDir({}, { ...run({ mode: "images", urls: ["https://public.example/p"] }), rows })).rejects.toThrow(/no image could be saved \(skipped: private address\)/);
    expect(hits).toEqual([]);
    const some = await toImagesDir({}, { ...run(), rows: [{ url: `${base}/img/b.png`, page: "https://public.example/" }, { url: `${base}/gone.png`, page: `${base}/` }] });
    expect(some).toMatch(/^1 images → .* \(1 failed, e\.g\. .*HTTP 404\)$/);
  });

  it("a response that is not an image is not saved", async () => {
    const r = await toImagesDir({}, { ...run(), rows: [{ url: `${base}/img/a.png` }, { url: `${base}/page.png` }] });
    const dir = r.split(" → ")[1].split(" (")[0];
    expect(r).toMatch(/\(1 failed, e\.g\. .*not an image \(text\/html\)\)$/);
    expect(readdirSync(dir)).toEqual(["1-a.png"]);
  });

  it("names that repeat (a long alt cut at 120 chars) get -<index> before the extension", async () => {
    const alt = "x".repeat(200);
    const r = await toImagesDir({ template: "{alt}" }, { ...run(), rows: [1, 2, 3].map(() => ({ url: `${base}/img/a.png`, alt })) });
    expect(r).toMatch(/^3 images → /);
    expect(readdirSync(r.split(" → ")[1]).sort()).toEqual([`${"x".repeat(120)}-2.png`, `${"x".repeat(120)}-3.png`, `${"x".repeat(120)}.png`]);
  });

  it("stops at the size and time budget and reports what it skipped", async () => {
    const rows = [1, 2, 3].map((i) => ({ url: `${base}/img/${i}.png` }));
    expect(await toImagesDir({}, { ...run(), rows }, { concurrency: 1, deadlineMs: 60_000, maxBytes: PNG.length })).toMatch(/^1 images → .* \(2 skipped: over the time or size budget\)$/);
    await expect(toImagesDir({}, { ...run(), rows }, { concurrency: 4, deadlineMs: 0, maxBytes: 1e9 })).rejects.toThrow(/no image could be saved \(3 skipped: over the time or size budget\)/);
  });

  it("is a config sink without secrets", () => {
    expect(sinkDef.parse({ type: "images_dir", template: "{index}" })).toEqual({ type: "images_dir", template: "{index}" });
    expect(() => sinkDef.parse({ type: "images_dir", path: "/etc" })).toThrow();
  });
});
