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
  // maps: a static look-alike of the Google Maps DOM the selectors in extension/src/core/maps.ts expect (live Maps is not tested in CI)
  if (path === "/maps/search/cafes") {
    const place = (i: number) => `<div><a class="hfpxzc" href="/maps/place/Cafe+${i}/@52.5,13.4,17z/data=!3d52.5${i}!4d13.4${i}">Cafe ${i}</a></div>`;
    return page(
      "cafes - Google Maps",
      `<div role="feed" style="height:200px;overflow:auto">${range(1, 3).map((i) => `<div style="height:120px">${place(i)}</div>`).join("")}</div>` +
        `<script>const feed=document.querySelector('[role="feed"]');let more=${js(range(4, 5).map(place))};` +
        `feed.addEventListener("scroll",()=>{if(!more.length)return;for(const h of more)feed.insertAdjacentHTML("beforeend",h);more=[];` +
        `feed.insertAdjacentHTML("beforeend",'<span class="HlvSq">You\\'ve reached the end of the list.</span>')})</script>`,
    );
  }
  const place = /^\/maps\/place\/Cafe\+(\d+)\//.exec(path);
  if (place) {
    const i = place[1];
    return page(
      `Cafe ${i} - Google Maps`,
      `<h1 class="DUwDvf">Cafe ${i}</h1><div class="F7nice"><span><span aria-hidden="true">4.${i}</span></span><span><span>(1${i}0)</span></span></div>` +
        `<button class="DkEaL">Coffee shop</button><button data-item-id="address" aria-label="Address: Street ${i}, Berlin">Street ${i}</button>` +
        `<a data-item-id="authority" href="https://cafe${i}.test/">cafe${i}.test</a><button data-item-id="phone:tel:+49301234${i}">030 1234${i}</button>` +
        `<div class="t39EBf" aria-label="Monday, 8 AM to 6 PM"></div>`,
    );
  }
  // unblocker: a cookie banner and an age gate over an article; a captcha page; the page's own handlers write #state
  if (path === "/blocked/overlays")
    return page(
      "Overlays",
      `<article><h1>Behind the overlays</h1><p>${"Some real content of the page. ".repeat(20)}</p><p id="state">state:</p></article>` +
        `<div id="onetrust-banner-sdk" style="position:fixed;bottom:0;left:0;right:0;height:80px;background:#fff">We use cookies. <button id="accept">Accept all</button><button id="reject">Reject all</button></div>` +
        `<div role="dialog" style="position:fixed;top:20%;left:20%;width:300px;height:150px;background:#eee">Are you over 18? <button id="adult">Yes, I am 18+</button><a href="/">No</a></div>` +
        `<script>const st=document.getElementById("state");const on=(id,t,box)=>document.getElementById(id).addEventListener("click",()=>{st.textContent+=" "+t;document.querySelector(box).remove()});` +
        `on("accept","consent:accepted","#onetrust-banner-sdk");on("reject","consent:rejected","#onetrust-banner-sdk");on("adult","age:confirmed","[role=dialog]")</script>`,
    );
  if (path === "/blocked/captcha")
    return page(
      "Checking your browser",
      `<h1>One more step</h1><div class="g-recaptcha" data-sitekey="e2e-sitekey" data-callback="onSolved" style="width:300px;height:80px"></div><textarea id="g-recaptcha-response" style="display:none"></textarea><p id="state">waiting</p>`,
      `<script>function onSolved(t){document.getElementById("state").textContent="solved:"+t;document.querySelector(".g-recaptcha").remove()}</script>`,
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

// Shopify: 3 products (p2 has an unavailable variant, p1 a third image), served at the fixture's origin
const variant = (p: number, v: number, available = true) => ({ id: p * 10 + v, option1: `Size ${v}`, option2: null, option3: null, sku: `P${p}-${v}`, grams: 300, price: `${p}9.00`, compare_at_price: null, requires_shipping: true, taxable: true, available, featured_image: null });
const products = [1, 2, 3].map((p) => ({
  id: p,
  handle: `shoe-${p}`,
  title: `Shoe ${p}`,
  body_html: `<p>Shoe number ${p}</p>`,
  vendor: "Acme",
  product_type: "Shoes",
  tags: ["e2e"],
  published_at: "2026-01-01T00:00:00Z",
  options: [{ name: "Size", position: 1, values: ["Size 1", "Size 2"] }],
  variants: p === 3 ? [variant(3, 1)] : [variant(p, 1), variant(p, 2, p !== 2)],
  images: (p === 1 ? ["a", "b", "c"] : ["a"]).map((n) => ({ src: `//cdn.shop.test/${p}${n}.jpg` })),
}));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/** Non-HTML routes as [content-type, body]: the SPA's JSON API, robots.txt, sitemaps, the Shopify store and images. */
function data(path: string, query: URLSearchParams, base: string): [string, string | Buffer] | null {
  if (path === "/meta.json") return ["application/json", JSON.stringify({ name: "E2E Shoes", myshopify_domain: "e2e-shoes.myshopify.com", published_products_count: 3, currency: "EUR" })];
  if (path === "/products.json") return ["application/json", JSON.stringify({ products: query.get("page") === "1" ? products : [] })];
  const pj = /^\/products\/shoe-(\d)\.js$/.exec(path);
  if (pj) return ["application/javascript", JSON.stringify({ variants: products[Number(pj[1]) - 1].variants.map((v) => ({ id: v.id, barcode: `400${v.id}`, available: v.available })) })];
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
  const solverTasks: Record<string, unknown>[] = []; // createTask bodies the fake captcha solver received
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    hits.push(u.pathname);
    if (req.method === "POST" && u.pathname.startsWith("/solver/")) {
      // a fake 2Captcha-style provider: createTask, then getTaskResult is ready at once
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (u.pathname === "/solver/createTask") solverTasks.push(body);
        const answer = u.pathname === "/solver/createTask" ? { errorId: 0, taskId: 7 } : { errorId: 0, status: "ready", solution: { gRecaptchaResponse: "E2E-TOKEN" } };
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
      });
      return;
    }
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
    solverTasks,
    setVersion: (v: number) => void (state.v = v),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
