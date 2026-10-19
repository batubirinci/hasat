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

export type Hook = { headers: IncomingHttpHeaders; body: string };

export async function fixtureServer() {
  const hooks: Hook[] = [];
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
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
    setVersion: (v: number) => void (state.v = v),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
