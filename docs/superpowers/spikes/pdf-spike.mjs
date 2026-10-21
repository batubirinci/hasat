// Spike for the trust layer (M0): what a PDF tab looks like to Hasat, whether a content script sees a 404's status,
// and whether an extension-origin fetch sends the site's cookies. Run: node docs/superpowers/spikes/pdf-spike.mjs [headed]
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

/** A one-page PDF with a real text layer (Helvetica, one line). */
function pdf(text) {
  const stream = `BT /F1 18 Tf 20 100 Td (${text}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = objs.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const server = createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/doc.pdf") return void res.writeHead(200, { "content-type": "application/pdf" }).end(pdf("Hello PDF"));
  if (u.pathname === "/report") return void res.writeHead(200, { "content-type": "application/pdf" }).end(pdf("No pdf suffix"));
  if (u.pathname === "/set-cookie") return void res.writeHead(200, { "content-type": "text/html", "set-cookie": ["lax=1; Path=/; SameSite=Lax", "strict=1; Path=/; SameSite=Strict"] }).end("<p>cookies set</p>");
  if (u.pathname === "/echo-cookie") return void res.writeHead(200, { "content-type": "text/plain" }).end(req.headers.cookie ?? "(none)");
  if (u.pathname === "/page") return void res.writeHead(200, { "content-type": "text/html" }).end("<p>ok page</p>");
  res.writeHead(404, { "content-type": "text/html" }).end("<p>not found</p>");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const ext = fileURLToPath(new URL("../../../extension/dist", import.meta.url));
const headed = process.argv[2] === "headed";
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "hasat-spike-")), {
  channel: "chromium",
  headless: !headed,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));

/** Opens url in a background tab like Hasat does, waits, then injects a probe the way Hasat's content script runs (isolated world). */
const probe = (url) =>
  sw.evaluate(async (url) => {
    const t = await chrome.tabs.create({ url, active: false });
    await new Promise((r) => setTimeout(r, 4000));
    const tab = await chrome.tabs.get(t.id).catch((e) => ({ status: `gone: ${e.message}` }));
    let inside;
    try {
      const [r] = await chrome.scripting.executeScript({
        target: { tabId: t.id },
        func: () => ({ contentType: document.contentType, href: location.href, responseStatus: performance.getEntriesByType("navigation")[0]?.responseStatus, bodyText: document.body?.innerText.slice(0, 80) }),
      });
      inside = r.result;
    } catch (e) {
      inside = `inject error: ${e.message}`;
    }
    await chrome.tabs.remove(t.id).catch(() => {});
    return { tabStatus: tab.status, tabUrl: tab.url, inside };
  }, url);

const results = {
  mode: headed ? "headed" : "headless",
  "404 page": await probe(`${base}/missing`),
  "200 page": await probe(`${base}/page`),
  "pdf with .pdf": await probe(`${base}/doc.pdf`),
  "pdf without suffix": await probe(`${base}/report`),
};
const page = await ctx.newPage();
await page.goto(`${base}/set-cookie`);
results["extension fetch cookies"] = await sw.evaluate((u) => fetch(u, { credentials: "include" }).then((r) => r.text()), `${base}/echo-cookie`);
results["extension fetch pdf head"] = await sw.evaluate(async (u) => {
  const r = await fetch(u);
  const b = new Uint8Array(await r.arrayBuffer());
  return { contentType: r.headers.get("content-type"), magic: String.fromCharCode(...b.slice(0, 5)) };
}, `${base}/report`);
console.log(JSON.stringify(results, null, 2));
await ctx.close();
server.close();
