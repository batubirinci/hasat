import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

const card = (i: number) =>
  `<div class="col card-item"><div class="thumb"><img src="/img/${i}.png" alt=""><h4 class="price">$${(100 + i).toFixed(2)}</h4>` +
  `<h4><a class="title" href="/product/${i}">Laptop ${i}</a></h4><p class="description">Model ${i}, 15.6"</p></div></div>`;
const range = (a: number, b: number) =>
  Array.from({ length: b - a + 1 }, (_, k) => a + k);
const js = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");
const page = (title: string, body: string, head = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>.card-item{height:400px}</style>${head}</head><body>` +
  `<nav><ul><li><a href="/">Home</a></li><li><a href="/a">A</a></li><li><a href="/b">B</a></li></ul></nav>${body}</body></html>`;

// /catalog changes between runs (diff_runs): version 2 drops item 1, adds item 5 and reprices item 3
const state = { v: 1 };
const priced = (i: number) =>
  state.v === 2 && i === 3 ? card(i).replace("$103.00", "$999.00") : card(i);

function route(path: string, query: URLSearchParams): string | null {
  if (path === "/list") {
    const n = Math.min(3, Math.max(1, Number(query.get("page")) || 1));
    const next =
      n < 3
        ? `<ul class="pager"><li><a rel="next" href="/list?page=${n + 1}">›</a></li></ul>`
        : "";
    return page(
      `List ${n}`,
      `<div class="grid">${range(4 * n - 3, 4 * n)
        .map(card)
        .join("")}</div>${next}`,
    );
  }
  if (path === "/scroll")
    return page(
      "Scroll",
      `<div class="grid">${range(1, 4).map(card).join("")}</div><script>const more=${js(range(5, 12).map(card))};let busy=false;` +
        `addEventListener("scroll",()=>{if(busy||!more.length)return;if(scrollY+innerHeight<document.documentElement.scrollHeight-2)return;busy=true;` +
        `setTimeout(()=>{const g=document.querySelector(".grid");for(const h of more.splice(0,4))g.insertAdjacentHTML("beforeend",h);busy=false},100)})</script>`,
    );
  if (path === "/more")
    return page(
      "More",
      `<div class="grid">${range(1, 4).map(card).join("")}</div><button class="load">Load more</button><script>const more=${js(range(5, 12).map(card))};` +
        `document.querySelector(".load").addEventListener("click",e=>setTimeout(()=>{const g=document.querySelector(".grid");` +
        `for(const h of more.splice(0,4))g.insertAdjacentHTML("beforeend",h);if(!more.length)e.target.remove()},100))</script>`,
    );
  if (path === "/catalog")
    return page(
      "Catalog",
      `<div class="grid">${(state.v === 1 ? [1, 2, 3, 4] : [2, 3, 4, 5]).map(priced).join("")}</div>`,
    );
  // an SPA: page 1 by fetch, the next pages by XHR (responseType json) on scroll — capture_api / mode "api"
  if (path === "/spa")
    return page(
      "SPA",
      `<div id="out"></div><script>let n=1,busy=false;const out=document.getElementById("out");` +
        `const render=d=>{for(const it of d.data.items)out.insertAdjacentHTML("beforeend","<p>"+it.name+"</p>")};` +
        `fetch("/api/items?page=1").then(r=>r.json()).then(render);` +
        `addEventListener("scroll",()=>{if(busy||n>=3)return;busy=true;const x=new XMLHttpRequest();x.open("GET","/api/items?page="+(++n));` +
        `x.responseType="json";x.onload=()=>{render(x.response);busy=false};x.send()})</script>`,
    );
  // contacts: a site whose emails and profiles sit on sub-pages, obfuscated; its logout link must never be opened
  if (path === "/company") return page("Company", `<p>Welcome to Company.</p><a href="/company/contact">Contact us</a><a href="/company/logout">Log out</a><a href="/company/team">Team</a>`);
  if (path === "/company/contact")
    return page("Contact", `<p>Write to sales (at) company (dot) test</p><a href="mailto:Info@Company.test">mail us</a><a href="https://www.linkedin.com/company/acme-co">LinkedIn</a>`);
  if (path === "/company/team") return page("Team", `<p>CEO: ceo AT company DOT test</p><a href="https://twitter.com/intent/tweet?text=hi">share</a><a href="https://x.com/acme_co">X</a>`);
  if (path === "/company/logout") return page("Bye", "<p>logged out</p>");
  if (path === "/article")
    return page(
      "An article",
      `<header><a href="/">Home</a> <a href="/blog">Blog</a></header><article><h1>Readable text</h1><p>The first paragraph has exactly ten words in it, see.</p>` +
        `<div class="share-buttons">Share on social</div><p>The second paragraph is short.</p></article><footer>© Footer text</footer>`,
      '<meta name="description" content="An article about text">',
    );
  if (path === "/gallery")
    return page(
      "Gallery",
      `<img src="/img/a.png" alt="Red shoe"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/img/b.png" alt="lazy"><div style="width:50px;height:50px;background-image:url('/img/bg.png')"></div>`,
      '<meta property="og:image" content="/img/og.png">',
    );
  const m = /^\/product\/(\d+)$/.exec(path);
  if (m) {
    const ld = {
      "@context": "https://schema.org",
      "@type": "Product",
      name: `Laptop ${m[1]}`,
      offers: {
        "@type": "Offer",
        price: String(100 + Number(m[1])),
        priceCurrency: "USD",
      },
    };
    return page(
      `Laptop ${m[1]}`,
      `<h1>Laptop ${m[1]}</h1>`,
      `<script type="application/ld+json">${js(ld)}</script>`,
    );
  }
  return null;
}

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/** Non-HTML routes as [content-type, body]: the SPA's JSON API, robots.txt, sitemaps and images. */
function data(path: string, query: URLSearchParams, base: string): [string, string | Buffer] | null {
  if (/^\/img\/\w+\.png$/.test(path)) return ["image/png", PNG];
  if (path === "/api/items") {
    const n = Math.min(3, Math.max(1, Number(query.get("page")) || 1));
    const items = range(4 * n - 3, 4 * n).map((i) => ({ id: i, name: `Item ${i}`, price: 10 + i, meta: { sku: `SKU-${i}` } }));
    return ["application/json", JSON.stringify({ data: { items }, page: n })];
  }
  const xml = (s: string): [string, string] => ["application/xml", `<?xml version="1.0" encoding="UTF-8"?>${s}`];
  const urlset = (urls: string[]) => xml(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`);
  if (path === "/robots.txt") return ["text/plain", `User-agent: *\nAllow: /\nSitemap: ${base}/sitemap_index.xml\n`];
  if (path === "/sitemap_index.xml")
    return xml(
      `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${base}/sitemap-products.xml</loc></sitemap>` +
        `<sitemap><loc>${base}/sitemap-pages.xml</loc></sitemap></sitemapindex>`,
    );
  if (path === "/sitemap-products.xml") return urlset(range(1, 12).map((i) => `${base}/product/${i}`));
  if (path === "/sitemap-pages.xml") return urlset(["/list", "/scroll", "/more"].map((p) => `${base}${p}`));
  return null;
}

export type Hook = { headers: IncomingHttpHeaders; body: string };

export async function fixtureServer() {
  const hooks: Hook[] = [];
  const hits: string[] = []; // every path requested
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    hits.push(u.pathname);
    if (req.method === "POST" && u.pathname === "/hook") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        hooks.push({
          headers: req.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        res.writeHead(204).end();
      });
      return;
    }
    const d = data(u.pathname, u.searchParams, `http://${req.headers.host}`);
    if (d) return void res.writeHead(200, { "content-type": d[0] }).end(d[1]);
    const html = route(u.pathname, u.searchParams);
    res.writeHead(html ? 200 : 404, {
      "content-type": "text/html; charset=utf-8",
    });
    res.end(html ?? "not found");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    hooks,
    hits,
    setVersion: (v: number) => void (state.v = v),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
