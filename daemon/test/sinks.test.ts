import { createHmac } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deliver, deliverAll, slug, type SinkTarget } from "../src/sinks";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ i: String(i), name: `n${i}` }));
const target = (n = 2): SinkTarget => ({ runId: "run-1", rows: rows(n), exportsDir: join(mkdtempSync(join(tmpdir(), "s61-sink-")), "exports"), base: "laptops" });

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
  it("posts batches of ≤500 rows signed with HMAC-SHA256 of the body; the secret itself is never sent", async () => {
    got.length = 0;
    expect(await deliver({ type: "webhook", url, secret: "s3cret" }, target(1001))).toBe(`1001 rows → ${new URL(url).origin}`);
    expect(got.map((g) => JSON.parse(g.body).rows.length)).toEqual([500, 500, 1]);
    for (const g of got) {
      expect(g.headers["x-scraper61-signature"]).toBe(`sha256=${createHmac("sha256", "s3cret").update(g.body).digest("hex")}`);
      expect(JSON.stringify(g)).not.toContain("s3cret");
    }
    expect(JSON.parse(got[2].body)).toMatchObject({ run_id: "run-1", offset: 1000, total: 1001 });
  });

  it("fails on a non-2xx answer; deliverAll records it and still delivers the other sinks", async () => {
    status = 500;
    const t = target();
    const errors = await deliverAll({ hook: { type: "webhook", url } }, ["hook", "missing", { type: "json" }], t);
    status = 204;
    expect(errors).toEqual(["hook: HTTP 500 at offset 0", 'missing: no sink named "missing" in ~/.scraper61/config.json']);
    expect(readdirSync(t.exportsDir).some((f) => f.endsWith(".json"))).toBe(true);
  });
});
