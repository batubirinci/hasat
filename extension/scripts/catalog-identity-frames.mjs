// Genuine unpacked MV3 Masa: seed only synthetic completed catalog inputs in an ephemeral profile.
// No injected UI, handlers, selections, match decisions, generated mock or external website.
import assert from "node:assert/strict";
import path from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { chromium } from "playwright";
import { finishRecordings, manifestFor } from "./frame-evidence.mjs";
import { measureText, assertTextGeometry } from "./ux-copy-metrics.mjs";
const out = path.resolve(process.env.H02_FRAME_DIR || "artifacts/catalog-identity");
await mkdir(out, { recursive: true });
const save = (f, x) => writeFile(path.join(out, f), JSON.stringify(x, null, 2));
await save("manifest.json", { status: "incomplete" });
const rowsA = [
  { title: "Sera Kupa", ean: "4006381333931", renk: "Mavi" },
  { title: "Nil Mini", marka: "Ay", specification: "X" },
  { title: "Pelin Set", brand: "P" },
  { title: "Vega", brand: "V", mpn: "VM-2", size: "M" },
  { title: "Masa PC", brand: "Ak", mpn: "X-1", "Capacity (GB)": 128, RAM: "8 GB" },
  { title: "Test", brand: "Ak", mpn: "X-2", variant: true },
];
const rowsB = [
  { name: "Pelin Set", brand: "P" },
  { name: "Sera Kupa", gtin: "04006381333931", color: "Mavi" },
  { name: "Nil Mini", brand: "Ay", specification: "Y" },
  { name: "Vega", brand: "V", mpn: "VM-2", size: "XL" },
  { title: "Masa PC", brand: "Ak", mpn: "X-1", "Capacity (GB)": 256, RAM: "16 GB" },
  { title: "Test", brand: "Ak", mpn: "X-2", variant: false },
];
const inputs = [
  ["A", rowsA, rowsA.length],
  ["B", rowsB, rowsB.length],
  ["Eksik", [{ title: "Eksik" }], 2],
];
const records = [],
  videos = [],
  t0 = performance.now(),
  ext = path.resolve("extension/dist");
const scope =
  "Actual compiled Hasat Masa, non-personal persistent Chromium profile with local synthetic IndexedDB inputs. Not a live catalog benchmark.";
const snap = async (pg) =>
  pg.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("scraper61", 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const t = db.transaction(["tables", "rows"], "readonly"),
          a = t.objectStore("tables").getAll(),
          b = t.objectStore("rows").getAll();
        t.oncomplete = () => resolve({ meta: a.result, rows: b.result });
        t.onerror = () => reject(t.error);
      });
    } finally {
      db.close();
    }
  });
const seed = async (pg) =>
  pg.evaluate(async (given) => {
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open("scraper61", 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore("tables", { keyPath: "id", autoIncrement: true });
        r.result.createObjectStore("rows", { keyPath: ["tableId", "idx"] });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const t = db.transaction(["tables", "rows"], "readwrite");
        given.forEach(([name, rows, n], i) => {
          const id = 91001 + i;
          t.objectStore("tables").put({
            id,
            name,
            kind: "list",
            columns: Object.keys(rows[0]),
            url: "",
            createdAt: id,
            rowCount: n,
            status: "completed",
          });
          rows.forEach((data, idx) => t.objectStore("rows").put({ tableId: id, idx, data }));
        });
        t.oncomplete = resolve;
        t.onerror = () => reject(t.error);
      });
    } finally {
      db.close();
    }
  }, inputs);
async function frame(pg, mode, action, when, loc, expected, check = async () => {}, textTarget = true) {
  await loc.waitFor({ state: "visible" });
  await loc.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }));
  await check();
  const box = await loc.boundingBox(),
    size = pg.viewportSize();
  assert.ok(
    box &&
      box.width &&
      box.height &&
      box.x >= -1 &&
      box.x + box.width <= size.width + 1 &&
      box.y >= -1 &&
      box.y + box.height <= size.height + 1,
    action + " not fully onscreen",
  );
  let lines;
  if (textTarget) {
    const geo = await loc.evaluate(measureText);
    lines = assertTextGeometry(geo);
  }
  const filename = mode + "-" + String(records.length + 1).padStart(3, "0") + "-" + action + "-" + when + ".png";
  await pg.screenshot({ path: path.join(out, filename), animations: "disabled" });
  records.push({
    mode,
    action,
    when,
    expected,
    observed: (await loc.innerText()).trim().slice(0, 250),
    lines,
    box,
    timestamp: new Date().toISOString(),
    elapsedMs: Math.round(performance.now() - t0),
    file: filename,
  });
  await save("actions.json", { scope, records });
}
for (const [mode, width, height, theme] of [
  ["desktop-light", 1280, 820, "light"],
  ["desktop-dark", 1280, 820, "dark"],
  ["mobile-light", 390, 844, "light"],
  ["mobile-dark", 390, 844, "dark"],
]) {
  const movies = await mkdtemp(path.join(tmpdir(), "hasat-h02-movie-"));
  let ctx, pg, failed;
  try {
    ctx = await chromium.launchPersistentContext("", {
      channel: "chromium",
      headless: true,
      chromiumSandbox: true,
      ...(process.env.H02_CHROMIUM ? { executablePath: process.env.H02_CHROMIUM } : {}),
      viewport: { width, height },
      recordVideo: { dir: movies, size: { width, height } },
      args: ["--disable-extensions-except=" + ext, "--load-extension=" + ext],
    });
    const w = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker"));
    const id = new URL(w.url()).host;
    await w.evaluate(async (th) => await chrome.storage.local.set({ theme: th, lang: "tr" }), theme);
    pg = await ctx.newPage();
    await pg.goto("chrome-extension://" + id + "/masa.html#/runs");
    await seed(pg);
    await pg.reload();
    await pg.waitForFunction(
      (th) => document.documentElement.dataset.theme === th && document.documentElement.lang === "tr",
      theme,
    );
    const before = await snap(pg);
    const btn = (name) => pg.getByRole("button", { name, exact: true });
    const txt = (loc, want) => async () => assert.equal((await loc.innerText()).trim(), want);
    const a = pg.getByRole("combobox", { name: "İlk katalog", exact: true }),
      b = pg.getByRole("combobox", { name: "İkinci katalog", exact: true });
    const h = pg.locator(".match-page h2"),
      cmp = btn("Karşılaştır");
    const pair = (key) => pg.locator('[data-pair="' + key + '"]');
    const expectVal = (s, k) => async () => assert.equal(await s.inputValue(), k);
    async function act(name, from, to, fn, check, expected, opts = {}) {
      await frame(
        pg,
        mode,
        name,
        "before",
        from,
        opts.before || "action control available",
        async () => {},
        opts.beforeText !== false,
      );
      await fn();
      await frame(pg, mode, name, "after", to, expected, check, opts.afterText !== false);
    }
    const entry = pg.getByRole("link", { name: "Katalogları eşleştir", exact: true });
    await act(
      "open",
      entry,
      pg.locator(".match-page h1"),
      async () => {
        await entry.focus();
        await entry.press("Enter");
      },
      async () => assert.equal(new URL(pg.url()).hash, "#/catalog-match"),
      "Keyboard opened catalog matcher",
    );
    await act(
      "empty",
      cmp,
      pg.getByRole("alert"),
      () => cmp.click(),
      txt(pg.getByRole("alert"), "İki farklı tamamlanmış kayıt seç."),
      "Empty selection is denied",
    );
    await act("pick-a", a, a, () => a.selectOption("p91001"), expectVal(a, "p91001"), "A selected", {
      beforeText: false,
      afterText: false,
    });
    await act("pick-short", b, b, () => b.selectOption("p91003"), expectVal(b, "p91003"), "Incomplete B selected", {
      beforeText: false,
      afterText: false,
    });
    await act(
      "short",
      cmp,
      pg.getByRole("alert"),
      () => cmp.click(),
      async () => {
        await txt(pg.getByRole("alert"), "Katalog eksik veya değişmiş. Yeniden seç.")();
        assert.equal(await btn("Eşleşmeleri indir (CSV)").count(), 0);
      },
      "Mismatch refuses partial data and export",
    );
    await act("pick-b", b, b, () => b.selectOption("p91002"), expectVal(b, "p91002"), "B selected", {
      beforeText: false,
      afterText: false,
    });
    await act(
      "compare",
      cmp,
      h,
      () => cmp.click(),
      async () => {
        await txt(h, "1 otomatik · 2 inceleme bekliyor")();
        assert.equal(await pg.locator("[data-pair]").count(), 3);
        assert.equal(await pair("3:3").count(), 0);
      },
      "One automatic pair, two review pairs, mismatching sizes excluded",
    );
    const ev = pair("0:1").locator('[data-proof="A"]');
    const toggle = pair("0:1").locator("summary");
    await act(
      "open-evidence",
      toggle,
      ev,
      async () => {
        await toggle.focus();
        await toggle.press("Enter");
      },
      async () => {
        assert.match(await ev.innerText(), /gtin: 4006381333931/);
        assert.match(await ev.innerText(), /color: Mavi/);
      },
      "Actual original barcode and color revealed on request",
    );
    await act(
      "close-evidence",
      toggle,
      toggle,
      () => toggle.click(),
      async () => assert.equal(await ev.isVisible(), false),
      "Closed evidence; concise pair remains",
    );
    const warning = pair("1:2").locator("[data-check-fields]"),
      reviewToggle = pair("1:2").locator("summary");
    await act(
      "open-uncertain",
      reviewToggle,
      warning,
      () => reviewToggle.click(),
      async () => {
        assert.equal(await warning.locator("a").count(), 2);
        assert.deepEqual(await warning.locator("a").evaluateAll((es) => es.map((e) => e.hash)), [
          "#/runs/panel/91001",
          "#/runs/panel/91002",
        ]);
        assert.ok((await warning.innerText()).includes("Alanlar farklı"));
      },
      "Unknown option mismatch opens source-row links rather than silently matching",
    );
    await act(
      "close-uncertain",
      reviewToggle,
      reviewToggle,
      () => reviewToggle.click(),
      async () => assert.equal(await warning.isVisible(), false),
      "Unknown-field details close without an implicit decision",
    );
    const reject = pair("1:2").getByRole("button", { name: "Reddet" }),
      accept = pair("2:0").getByRole("button", { name: "Onayla" });
    await act(
      "reject",
      reject,
      pair("1:2").locator("strong"),
      async () => {
        await reject.focus();
        await reject.press("Enter");
      },
      async () => assert.match(await pair("1:2").locator("strong").innerText(), /^Reddedildi/),
      "Keyboard rejected name-only pair",
    );
    await act(
      "confirm",
      accept,
      pair("2:0").locator("strong"),
      () => accept.click(),
      async () => assert.match(await pair("2:0").locator("strong").innerText(), /^Onaylandı/),
      "Explicitly confirmed different ambiguous pair",
    );
    const show = btn("Eşleşmeleri göster");
    await act(
      "result",
      show,
      h,
      () => show.click(),
      async () => {
        await txt(h, "2 eşleşen çift")();
        assert.match(await pg.locator("main").innerText(), /A3 → B1/);
        assert.doesNotMatch(await pg.locator("main").innerText(), /A2 → B3/);
      },
      "One automatic and one confirmed row; rejected pair absent",
    );
    const csv = btn("Eşleşmeleri indir (CSV)");
    await act(
      "export",
      csv,
      csv,
      async () => {
        const [dl] = await Promise.all([pg.waitForEvent("download"), csv.click()]);
        assert.equal(dl.suggestedFilename(), "hasat-catalog-matches.csv");
        const target = path.join(out, mode + "-matches.csv");
        await dl.saveAs(target);
        const raw = await readFile(target, "utf8"),
          lines = raw.split("\r\n");
        assert.equal(raw.charCodeAt(0), 0xfeff);
        assert.equal(lines.length, 3);
        assert.equal(
          lines[0].slice(1),
          "left_catalog,right_catalog,left_row,right_row,left_name,right_name,decision,evidence,left_evidence,right_evidence",
        );
        assert.match(lines[1], /^p91001,p91002,1,2,Sera Kupa,Sera Kupa,auto,gtin,/);
        assert.match(lines[2], /^p91001,p91002,3,1,Pelin Set,Pelin Set,confirmed,title,/);
        assert.doesNotMatch(raw, /Nil Mini|Vega/);
      },
      async () => assert.deepEqual(await snap(pg), before),
      "Downloaded actual two-row CSV and preserved source snapshots",
    );
    const back = btn("İncelemeye dön");
    await act("back", back, h, () => back.click(), txt(h, "1 otomatik · 0 inceleme bekliyor"), "Back preserves decisions");
    const undo = pair("1:2").getByRole("button", { name: "Kararı geri al" });
    await act(
      "undo",
      undo,
      pair("1:2").locator("strong"),
      () => undo.click(),
      async () => assert.match(await pair("1:2").locator("strong").innerText(), /^İncele/),
      "Undid rejection without editing either catalog",
    );
    const change = btn("Katalogları değiştir");
    await act(
      "cancel",
      change,
      a,
      () => change.click(),
      async () => {
        await expectVal(a, "p91001")();
        assert.equal(await pg.locator("[data-pair]").count(), 0);
        assert.deepEqual(await snap(pg), before);
      },
      "Discarded draft; both original catalogs intact",
      { afterText: false },
    );
  } catch (e) {
    failed = e;
    if (pg) await pg.screenshot({ path: path.join(out, mode + "-failure.png") }).catch(() => {});
    await save("failure.json", { mode, error: String(e), records: records.length });
  } finally {
    try {
      if (ctx && pg) videos.push(...(await finishRecordings(ctx, [[mode + ".webm", pg]], movies, out)));
      else if (ctx) await ctx.close();
    } catch (e) {
      failed ??= e;
    }
    await rm(movies, { recursive: true, force: true });
  }
  if (failed) throw failed;
}
const modes = ["desktop-light", "desktop-dark", "mobile-light", "mobile-dark"];
for (const m of modes) assert.equal(records.filter((x) => x.mode === m).length, 36, "all 18 action pairs required: " + m);
assert.equal(videos.length, 4);
await save("manifest.json", {
  status: "complete",
  scope,
  source: process.env.GITHUB_SHA ?? null,
  records: records.length,
  videos,
  files: await manifestFor(out, [
    "actions.json",
    ...records.map((r) => r.file),
    ...modes.map((m) => m + "-matches.csv"),
    ...videos,
  ]),
});
