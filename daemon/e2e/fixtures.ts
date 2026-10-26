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

// ---- agent-feedback fixtures (docs/superpowers/plans/2026-10-23-agent-feedback-roadmap.md): an AA / OpenRouter look-alike ----
const llm = (i: number) => ({
  slug: `lab${i % 4}/model-${i}`,
  name: `Model ${i}`,
  model_type: "llm" as const,
  open_weights: i % 2 === 0,
  pricing: { input: +(0.1 * i).toFixed(2), output: +(0.3 * i).toFixed(2) },
  benchmark_data: {
    evaluations: { artificial_analysis_intelligence_index: +(20 + i * 1.5).toFixed(1), mmlu_pro: +(0.5 + i / 100).toFixed(2) },
    categories: range(1, 60).map((c) => ({ id: c, name: `Category ${c}`, score: +(((i * c) % 97) / 100).toFixed(2), description: "x".repeat(40) })),
  },
});
const image = (i: number) => ({ slug: `lab${i % 4}/model-${i}`, name: `Image ${i}`, model_type: "image" as const, elo: 1000 + i * 7, styles: ["photo", "art"] });
const video = (i: number) => ({ slug: `lab${i % 4}/model-${i}`, name: `Video ${i}`, model_type: "video" as const, elo_video: 900 + i * 5, max_seconds: 10 });
/** 30 models of three shapes: i % 5 = 1, 2 → llm (12); 3, 4 → image (12); 0 → video (6). */
export const MODELS = range(1, 30).map((i) => [video, llm, llm, image, image][i % 5](i));
export const LLMS = range(1, 30)
  .filter((i) => i % 5 === 1 || i % 5 === 2)
  .map(llm);
/**
 * Artificial Analysis' benchmark list as openrouter.ai embeds it: llms only (the benchmarked ones), two or three variants
 * each (Low, High, Max) under the same permaslug — the last variant holds the highest intelligence index.
 */
export const AA = LLMS.flatMap((m, k) =>
  ["Low", "High", "Max"].slice(3 - (2 + (k % 2))).map((variant, j, vs) => ({
    permaslug: m.slug,
    variant,
    intelligence_index: +(m.benchmark_data.evaluations.artificial_analysis_intelligence_index - 2 * (vs.length - 1 - j)).toFixed(1),
  })),
);
const slugHash = (s: string) => [...s].reduce((a, c) => a + c.charCodeAt(0), 0);
/** A model's provider stats; throttled slugs answer 429 once (Retry-After: 1) before 200. */
export function throughput(slug: string) {
  const h = slugHash(slug);
  const providers = range(0, 2).map((p) => ({ provider: `provider-${p}`, throughput_tps: 40 + ((h * (p + 3)) % 160), latency_ms: 200 + ((h * (p + 7)) % 800) }));
  return { permaslug: slug, providers, throttled: h % 3 === 0 };
}
const PROVIDER_IDS = ["0b6d3a4e-1c2f-4a5b-8c7d-9e0f1a2b3c4d", "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9", "c0d1e2f3-a4b5-4c6d-8e7f-0a1b2c3d4e5f"];
/** A model's daily stats keyed by provider UUID, as openrouter.ai answers them ({x: day, y: {<uuid>: value}}); some last days have 2 providers. */
export function series(slug: string, metric: "throughput" | "latency") {
  const h = slugHash(slug) + (metric === "latency" ? 101 : 0);
  return ["2026-10-20", "2026-10-21", "2026-10-22"].map((x, d) => ({
    x,
    y: Object.fromEntries(
      PROVIDER_IDS.slice(0, d === 2 && h % 2 ? 2 : 3).map((id, p) => [id, metric === "latency" ? 200 + ((h * (p + d + 7)) % 800) : 40 + ((h * (p + d + 3)) % 160)]),
    ),
  }));
}
export const DESKS = range(1, 10).map((n) => ({ name: `Desk ${n}`, price: 50 + ((n * 37) % 200) }));
const TEAMS = ["Lions", "Bears", "Owls", "Foxes", "Hawks", "Wolves", "Otters", "Lynx"];
export const RANKINGS = range(1, 8)
  .map((rank) => ({ rank, team: TEAMS[(rank * 3) % 8], points: 100 - rank * 6 }))
  .reverse();
export const FEED_SIZE = 2000;
let feed = "";
const feedJson = () => (feed ||= JSON.stringify({ posts: range(1, FEED_SIZE).map((id) => ({ id, title: `Post ${id}`, body: "lorem ".repeat(100) })) }));
const served429 = new Set<string>();

/** news.ycombinator.com's markup: a story is three sibling rows (title row, points row, spacer) */
const story = (k: number) =>
  `<tr class="athing submission" id="s${k}"><td class="title"><span class="rank">${k}.</span></td><td class="votelinks"><center><a href="/vote?id=${k}"><div class="votearrow"></div></a></center></td>` +
  `<td class="title"><span class="titleline"><a href="/story/${k}">Story number ${k}</a></span></td></tr>` +
  `<tr><td colspan="2"></td><td class="subtext"><span class="subline"><span class="score">${10 * k} points</span> by <a class="hnuser" href="/user?id=u${k}">user${k}</a> <span class="age"><a href="/item?id=${k}">${k} hours ago</a></span> | <a href="/item?id=${k}">${k} comments</a></span></td></tr>` +
  `<tr class="spacer" style="height:5px"></tr>`;

function route(path: string, query: URLSearchParams, host: string): string | null {
  if (path === "/stories") return page("Stories", `<table id="hnmain"><tbody><tr id="bigbox"><td><table class="itemlist"><tbody>${range(1, 8).map(story).join("")}<tr class="morespace"></tr><tr><td colspan="2"></td><td class="title"><a class="morelink" href="/stories?p=2">More</a></td></tr></tbody></table></td></tr></tbody></table>`);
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
  // a list that ends at a sign-up wall (Dribbble logged out): one page of cards; a scroll brings a sign-up modal, never more cards
  if (path === "/wall")
    return page(
      "Wall",
      `<div class="grid">${range(1, 4).map(card).join("")}</div><script>addEventListener("scroll",()=>{if(document.getElementById("wall"))return;` +
        `document.body.insertAdjacentHTML("beforeend",'<div id="wall" role="dialog" aria-modal="true" style="position:fixed;top:20%;left:20%;width:300px;height:200px;background:#fff">` +
        `<h2>Sign up to continue</h2><p>See every shot with a free account.</p><a href="/signup">Sign up</a></div>')})</script>`,
    );
  if (path === "/blocked/captcha")
    return page(
      "Checking your browser",
      `<h1>One more step</h1><div class="g-recaptcha" data-sitekey="e2e-sitekey" data-callback="onSolved" style="width:300px;height:80px"></div><textarea id="g-recaptcha-response" style="display:none"></textarea><p id="state">waiting</p>`,
      `<script>function onSolved(t){document.getElementById("state").textContent="solved:"+t;document.querySelector(".g-recaptcha").remove()}</script>`,
    );
  const names = (xs: { name: string }[]) => `<ul class="names">${xs.map((x) => `<li>${x.name}</li>`).join("")}</ul>`;
  if (path === "/ssr/next")
    return page("Models", `<h1>Models</h1>${names(LLMS)}<script id="__NEXT_DATA__" type="application/json">${js({ props: { pageProps: { models: LLMS } }, page: "/models", buildId: "e2e" })}</script>`);
  if (path === "/ssr/app") {
    // the app router's RSC flight data: lines "<hex id>:<json>", split across pushes mid-line like a streamed page
    const flight = `0:["$","main",null,{}]\n5:${JSON.stringify({ models: LLMS.map((m) => ({ slug: m.slug, name: m.name, intelligence: m.benchmark_data.evaluations.artificial_analysis_intelligence_index })) })}\n`;
    const half = Math.floor(flight.length / 2);
    const push = (s: string) => `<script>self.__next_f.push([1,${js(s)}])</script>`;
    return page("Models", `<h1>Models</h1>${names(LLMS)}<script>(self.__next_f=self.__next_f||[]).push([0])</script>${push(flight.slice(0, half))}${push(flight.slice(half))}`);
  }
  if (path === "/ssr/jsonld") {
    const ld = {
      "@context": "https://schema.org",
      "@type": "ItemList",
      itemListElement: DESKS.map((d, k) => ({ "@type": "ListItem", position: k + 1, item: { "@type": "Product", name: d.name, offers: { "@type": "Offer", price: d.price, priceCurrency: "EUR" } } })),
    };
    return page("Desks", `<h1>Desks</h1>${names(DESKS)}`, `<script type="application/ld+json">${js(ld)}</script>`);
  }
  if (path === "/ssr/script-json")
    return page("Rankings", `<h1>Rankings</h1><ul>${TEAMS.map((t) => `<li>${t}</li>`).join("")}</ul><script type="application/json" id="__NUXT_DATA__">${js({ state: { rankings: RANKINGS } })}</script>`);
  // a model page: its stats come from /stats/throughput?permaslug=<the slug in the path>; auth, flags and newsletter calls are noise
  const model = /^\/models\/(lab\d\/model-\d+)$/.exec(path);
  if (model) {
    const noise = `http://localhost:${host.split(":")[1]}`;
    return page(
      `Model ${model[1]}`,
      `<h1>${model[1]}</h1><div id="chart">loading chart…</div><script>` +
        `fetch(${js(noise + "/v1/client")});fetch(${js(noise + "/v1/environment")});fetch(${js(noise + "/initialize")},{method:"POST",body:"{}"});fetch("/newsletter/status");` +
        `fetch("/stats/throughput?permaslug="+encodeURIComponent(${js(model[1])})).then(r=>r.json()).then(()=>{document.getElementById("chart").textContent="chart drawn"})</script>`,
    );
  }
  if (path === "/feed")
    return page("Feed", `<h1>Latest posts</h1><div id="feed"></div><script>fetch("/api/feed").then(r=>r.json()).then(d=>{document.getElementById("feed").dataset.n=d.posts.length})</script>`);
  if (path === "/seo/" || path === "/seo/x") return page("SEO", `<article><h1>SEO landing page</h1><p>${"Search engine landing text. ".repeat(30)}</p></article>`);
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

// Dribbble's search grid behind AWS WAF's bot check
const shot = (k: number) =>
  `<li class="shot-thumbnail js-thumbnail shot-thumbnail-container" id="screenshot-${k}"><a class="shot-link" href="/shots/${k}"><img src="/img/${k}.png" alt=""></a>` +
  `<div class="shot-details"><span class="shot-title">Football dashboard ${k}</span><a class="user" href="/designer${k}">Designer ${k}</a></div></li>`;
const WAF_PAGE =
  `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title></title><script>window.gokuProps = {"key":"e2e"};</script><script src="/waf/challenge.js"></script></head>` +
  `<body><div id="challenge-container"></div><script>AwsWafIntegration.getToken().then(() => window.location.reload(true));</script></body></html>`;

/** Non-HTML routes as [content-type, body]: the SPA's JSON API, robots.txt, sitemaps, the Shopify store and images. */
type Data = [string, string | Buffer, number?, Record<string, string>?];
function data(path: string, query: URLSearchParams, base: string, cookie = ""): Data | null {
  // AWS WAF's bot check as dribbble.com serves it to a browser without its token: 202, x-amzn-waf-action: challenge, a script that gets
  // the token (a cookie for this page's path, after 300 ms) and reloads; behind it the shots. /waf/stuck never gets a token.
  if (path === "/waf/challenge.js")
    return ["text/javascript", `window.AwsWafIntegration={getToken:()=>new Promise(r=>{if(location.pathname==="/waf/stuck")return;setTimeout(()=>{document.cookie="aws-waf-token=e2e; path="+location.pathname;r()},300)})}`];
  if (path.startsWith("/waf/"))
    return /(?:^|;\s*)aws-waf-token=e2e(?:;|$)/.test(cookie)
      ? ["text/html; charset=utf-8", page("Football dashboards", `<main><ol class="js-thumbnail-grid shots-grid group">${range(1, 8).map(shot).join("")}</ol></main>`)]
      : ["text/html; charset=utf-8", WAF_PAGE, 202, { "x-amzn-waf-action": "challenge" }];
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
  const json = (v: unknown, status = 200, headers?: Record<string, string>): Data => ["application/json", JSON.stringify(v), status, headers];
  if (path === "/api/v1/models") return json({ data: MODELS });
  if (path === "/api/feed") return ["application/json", feedJson()];
  if (path === "/stats/throughput") {
    const slug = query.get("permaslug");
    if (!slug) return json({ error: "permaslug is required" }, 400);
    if (!MODELS.some((m) => m.slug === slug)) return json({ error: "unknown model" }, 404);
    const t = throughput(slug);
    if (t.throttled && !served429.has(slug)) {
      served429.add(slug);
      return json({ error: "rate limited" }, 429, { "retry-after": "1" });
    }
    return json({ data: { permaslug: t.permaslug, providers: t.providers } });
  }
  if (path === "/stats/series") {
    const slug = query.get("permaslug");
    const metric = query.get("metric");
    if (!slug || (metric !== "throughput" && metric !== "latency")) return json({ error: "permaslug and metric (throughput | latency) are required" }, 400);
    if (!MODELS.some((m) => m.slug === slug)) return json({ error: "unknown model" }, 404);
    return json({ data: series(slug, metric) });
  }
  if (path === "/api/aa/all") return json({ data: AA });
  // noise a real page calls: auth (Clerk-like), feature flags (Statsig-like), newsletter
  if (path === "/v1/client")
    return json({ response: { sessions: [{ id: "sess_1", status: "active", user: { id: "user_1" } }, { id: "sess_2", status: "ended", user: { id: "user_1" } }] }, client: { id: "client_1" } });
  if (path === "/v1/environment") return json({ auth_config: { single_session_mode: true }, display_config: { theme: "light" } });
  if (path === "/initialize") return json({ feature_gates: { new_chart: { value: true } }, dynamic_configs: {}, has_updates: true });
  if (path === "/newsletter/status") return json({ subscribed: false });
  const xml = (s: string): [string, string] => ["application/xml", `<?xml version="1.0" encoding="UTF-8"?>${s}`];
  const urlset = (urls: string[]) => xml(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`);
  if (path === "/robots.txt") return ["text/plain", `User-agent: *\nDisallow: /seo/\nAllow: /\nSitemap: ${base}/sitemap_index.xml\n`];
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
    // the browser's identity as a site sees it: this request's headers as JSON, and a page that shows its own navigation request,
    // a same-origin request it makes (the hints a page asked for in Accept-CH) and what its scripts read from navigator (language too)
    if (u.pathname === "/echo-headers") return void res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" }).end(JSON.stringify({ headers: req.headers }));
    if (u.pathname === "/echo-page") {
      const line = (id: string, v: string) => `<p id="${id}">${id}: ${v.replace(/</g, "&lt;")}</p>`;
      const show = (h: IncomingHttpHeaders) => JSON.stringify(Object.fromEntries(Object.entries(h).filter(([k]) => k === "user-agent" || k === "accept-language" || k.startsWith("sec-ch-ua"))));
      return void res
        .writeHead(200, { "content-type": "text/html; charset=utf-8", "accept-ch": "Sec-CH-UA-Full-Version-List, Sec-CH-UA-Platform-Version" })
        .end(
          `<!doctype html><title>Echo</title><article><h1>Echo</h1>${line("navigation", show(req.headers))}<p id="request"></p><p id="script"></p></article>` +
            `<script>const x=new XMLHttpRequest();x.open("GET","/echo-headers",false);x.send();const h=JSON.parse(x.responseText).headers;` +
            `document.getElementById("request").textContent="request: "+JSON.stringify(Object.fromEntries(Object.entries(h).filter(([k])=>k==="user-agent"||k==="accept-language"||k.startsWith("sec-ch-ua"))));` +
            `document.getElementById("script").textContent="script: "+JSON.stringify({userAgent:navigator.userAgent,language:navigator.language,languages:navigator.languages,brands:navigator.userAgentData&&navigator.userAgentData.brands})</script>`,
        );
    }
    const d = data(u.pathname, u.searchParams, `http://${req.headers.host}`, req.headers.cookie);
    if (d) return void res.writeHead(d[2] ?? 200, { "content-type": d[0], "access-control-allow-origin": "*", ...d[3] }).end(d[1]);
    const html = route(u.pathname, u.searchParams, req.headers.host ?? "");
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
    reset: () => {
      state.v = 1;
      served429.clear();
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
