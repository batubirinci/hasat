# Faz 0 — Fixture'lar ve eval seti: uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Raporlanan ajan oturumunu offline fixture sitesinde yeniden üretmek ve Hasat'ın ajan kullanımını (çağrı sayısı, token, Hasat dışına çıkış, en büyük yanıt) ölçen tekrarlanabilir bir eval kurmak. Sonra sonraki fazların karşılaştıracağı taban ölçümü almak.

**Architecture:**
- Fixture verisi (`MODELS`, `throughput()`, …) ve yeni rotalar `daemon/e2e/fixtures.ts`'te durur. Sonraki fazların e2e testleri ve eval aynı veriyi kullanır.
- `daemon/eval/` üç dosyadır:
  - `tasks.ts`: görevler; beklenen cevaplar fixture verisinden hesaplanır.
  - `metrics.ts`: `claude -p` stream-json çıktısını saf fonksiyonla ölçer.
  - `run.ts`: fixture sunucusu + izole bir Hasat daemon'u (`HASAT_HOME`, rastgele port) + görev başına bir `claude -p` oturumu → sonuç tablosu.

**Tech Stack:** Node ≥ 22.13 (`--experimental-strip-types` ile `.ts` doğrudan çalışır), `node:util parseArgs`, Vitest, Claude Code CLI (`-p --output-format stream-json`).

**Kararlar:**
- Oturumun gerçek model kimliği (`system/init`) sonuca yazılır: `sonnet` gibi takma adlar CLI sürümüne göre farklı modellere çözülür.
- Alt oturum, Claude Code içinden başlatıldığını belli eden ortam değişkenleri (`CLAUDECODE`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_CHILD_SESSION`) silinerek başlatılır.
- Ajan yalnızca Hasat araçlarına izinlidir: `--allowedTools "mcp__hasat__*"`. Bash, WebFetch, Read gibi diğer araçlar görünür kalır ama `-p` modunda izin istedikleri için reddedilir. Bu girişimler `off_hasat` sayılır. Reddedilmek, ölçülen şeyin kendisidir: "Hasat tek başına yetiyor mu?"
- Kullanıcının canlı MCP'si ve ayarları devre dışıdır: `--strict-mcp-config`, `--setting-sources project` (boş cwd), `--disallowedTools Skill`. Skill, repodaki `skill/SKILL.md`'den `--append-system-prompt-file` ile verilir.
- `ToolSearch`, harness'ın ertelenmiş araç yüklemesidir; `off_hasat`'a sayılmaz.
- Claude Code büyük bir MCP yanıtını dosyaya döküp yerine kısa bir not koyduğu için gerçek boyut stream'de görünmez. Bu yüzden ayrıca `oversize` sayılır: tool_result metni "exceeds maximum allowed tokens" ya da "saved to" içeriyorsa.
- Live görevler `--live` ile çalışır ve kabul ölçütü değildir.

---

### Task 1: Fixture verisi ve rotalar

**Files:**
- Modify: `daemon/e2e/fixtures.ts` (veri dışa aktarımı, `route`'a host parametresi, `data` dönüşüne status/headers, robots, CORS, `reset`)
- Test: `daemon/test/fixtures.test.ts`

- [ ] **Step 1: Failing test yaz** (`daemon/test/fixtures.test.ts`)

```ts
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FEED_SIZE, LLMS, MODELS, fixtureServer, throughput } from "../e2e/fixtures";

let fx: Awaited<ReturnType<typeof fixtureServer>>;
beforeAll(async () => void (fx = await fixtureServer()));
afterAll(() => fx.close());
const get = (p: string, host?: string) => fetch((host ?? fx.base) + p);

describe("agent-feedback fixtures", () => {
  it("models: 12 llm, 12 image, 6 video, llm rows nested with a long categories array", async () => {
    const r = await get("/api/v1/models");
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    const { data } = (await r.json()) as { data: { model_type: string }[] };
    expect(data).toHaveLength(30);
    expect(MODELS.filter((m) => m.model_type === "llm")).toHaveLength(12);
    expect(LLMS).toHaveLength(12);
    expect(data.filter((m) => m.model_type === "image")).toHaveLength(12);
    expect(JSON.stringify(LLMS[0].benchmark_data.categories).length).toBeGreaterThan(4000);
  });
  it("throughput: 400 without permaslug, 429 once then 200 for throttled slugs, 404 unknown", async () => {
    const r400 = await get("/stats/throughput?slug=lab1/model-1");
    expect(r400.status).toBe(400);
    expect(await r400.text()).toContain("permaslug");
    expect((await get("/stats/throughput?permaslug=nope/x")).status).toBe(404);
    const throttled = LLMS.map((m) => m.slug).filter((s) => throughput(s).throttled);
    expect(throttled.length).toBeGreaterThan(0);
    const u = `/stats/throughput?permaslug=${encodeURIComponent(throttled[0])}`;
    const first = await get(u);
    expect(first.status).toBe(429);
    expect(first.headers.get("retry-after")).toBe("1");
    const second = await get(u);
    expect(second.status).toBe(200);
    expect(((await second.json()) as { data: { providers: unknown[] } }).data.providers).toHaveLength(3);
    fx.reset();
    expect((await get(u)).status).toBe(429);
  });
  it("SSR pages embed their data", async () => {
    expect(await (await get("/ssr/next")).text()).toMatch(/<script id="__NEXT_DATA__" type="application\/json">\{"props"/);
    expect(await (await get("/ssr/app")).text()).toContain("self.__next_f.push([1,");
    expect(await (await get("/ssr/jsonld")).text()).toContain('"@type":"ItemList"');
    expect(await (await get("/ssr/script-json")).text()).toContain('<script type="application/json" id="__NUXT_DATA__">');
  });
  it("model page calls the throughput API and noise on another host", async () => {
    const html = await (await get("/models/lab1/model-1")).text();
    expect(html).toContain("/stats/throughput?permaslug=");
    expect(html).toContain(`http://localhost:${new URL(fx.base).port}/v1/client`);
    const noise = await get("/v1/client", `http://localhost:${new URL(fx.base).port}`);
    expect(noise.status).toBe(200);
  });
  it("robots disallows /seo/, the feed is over 1 MB", async () => {
    expect(await (await get("/robots.txt")).text()).toContain("Disallow: /seo/");
    expect((await get("/seo/x")).status).toBe(200);
    const feed = await (await get("/api/feed")).text();
    expect(feed.length).toBeGreaterThan(1_000_000);
    expect((JSON.parse(feed) as { posts: unknown[] }).posts).toHaveLength(FEED_SIZE);
  });
});
```

- [ ] **Step 2: Çalıştır, kırmızı olduğunu gör**

Run: `npx vitest run daemon/test/fixtures.test.ts`
Expected: FAIL. `MODELS` / `LLMS` / `throughput` / `FEED_SIZE` / `reset` dışa aktarılmadığı için import ya da tip hatası.

- [ ] **Step 3: Uygula** (`daemon/e2e/fixtures.ts`)

`state`'in yanına veri ve yardımcılar (dosyanın `priced`'tan hemen sonrası):

```ts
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
export const LLMS = range(1, 30).filter((i) => i % 5 === 1 || i % 5 === 2).map(llm);
const slugHash = (s: string) => [...s].reduce((a, c) => a + c.charCodeAt(0), 0);
/** A model's provider stats; throttled slugs answer 429 once (Retry-After: 1) before 200. */
export function throughput(slug: string) {
  const h = slugHash(slug);
  const providers = range(0, 2).map((p) => ({ provider: `provider-${p}`, throughput_tps: 40 + ((h * (p + 3)) % 160), latency_ms: 200 + ((h * (p + 7)) % 800) }));
  return { permaslug: slug, providers, throttled: h % 3 === 0 };
}
export const DESKS = range(1, 10).map((n) => ({ name: `Desk ${n}`, price: 50 + ((n * 37) % 200) }));
const TEAMS = ["Lions", "Bears", "Owls", "Foxes", "Hawks", "Wolves", "Otters", "Lynx"];
export const RANKINGS = range(1, 8).map((rank) => ({ rank, team: TEAMS[(rank * 3) % 8], points: 100 - rank * 6 })).reverse();
export const FEED_SIZE = 2000;
let feed = "";
const feedJson = () => (feed ||= JSON.stringify({ posts: range(1, FEED_SIZE).map((id) => ({ id, title: `Post ${id}`, body: "lorem ".repeat(100) })) }));
const served429 = new Set<string>();
```

`route` imzası `route(path: string, query: URLSearchParams, host: string)` olur. `/product/` eşleşmesinden önce şu rotalar eklenir:

```ts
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
    const ld = { "@context": "https://schema.org", "@type": "ItemList", itemListElement: DESKS.map((d, k) => ({ "@type": "ListItem", position: k + 1, item: { "@type": "Product", name: d.name, offers: { "@type": "Offer", price: d.price, priceCurrency: "EUR" } } })) };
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
  if (path === "/feed") return page("Feed", `<h1>Latest posts</h1><div id="feed"></div><script>fetch("/api/feed").then(r=>r.json()).then(d=>{document.getElementById("feed").dataset.n=d.posts.length})</script>`);
  if (path === "/seo/" || path === "/seo/x") return page("SEO", `<article><h1>SEO landing page</h1><p>${"Search engine landing text. ".repeat(30)}</p></article>`);
```

`data` dönüşü `[contentType, body, status?, headers?]` olur:

```ts
type Data = [string, string | Buffer, number?, Record<string, string>?];
function data(path: string, query: URLSearchParams, base: string): Data | null {
```

`data`'ya, `/api/items`'ın yanına eklenenler:

```ts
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
  // noise a real page calls: auth (Clerk-like), feature flags (Statsig-like), newsletter
  if (path === "/v1/client") return json({ response: { sessions: [{ id: "sess_1", status: "active", user: { id: "user_1" } }, { id: "sess_2", status: "ended", user: { id: "user_1" } }] }, client: { id: "client_1" } });
  if (path === "/v1/environment") return json({ auth_config: { single_session_mode: true }, display_config: { theme: "light" } });
  if (path === "/initialize") return json({ feature_gates: { new_chart: { value: true } }, dynamic_configs: {}, has_updates: true });
  if (path === "/newsletter/status") return json({ subscribed: false });
```

robots satırı:

```ts
  if (path === "/robots.txt") return ["text/plain", `User-agent: *\nDisallow: /seo/\nAllow: /\nSitemap: ${base}/sitemap_index.xml\n`];
```

Sunucu: `route(u.pathname, u.searchParams, req.headers.host ?? "")` çağrılır, data yanıtı şöyle yazılır:

```ts
    if (d) return void res.writeHead(d[2] ?? 200, { "content-type": d[0], "access-control-allow-origin": "*", ...d[3] }).end(d[1]);
```

`fixtureServer` dönüşüne:

```ts
    reset: () => {
      state.v = 1;
      served429.clear();
    },
```

- [ ] **Step 4: Çalıştır, yeşil olduğunu gör**

Run: `npx vitest run daemon/test/fixtures.test.ts && npm run typecheck`
Expected: 5 test PASS, typecheck temiz.

- [ ] **Step 5: Mevcut e2e'nin bozulmadığını doğrula**

Run: `HOME=<scratch> TMPDIR=<scratch> PLAYWRIGHT_BROWSERS_PATH=~/Library/Caches/ms-playwright npm run test:e2e`
Expected: önceki kadar PASS. robots'a `Disallow: /seo/` eklendi ama hiçbir mevcut sayfa `/seo/`'ya link vermiyor; sitemap testleri yalnızca `Sitemap:` satırını okuyor.

- [ ] **Step 6: Commit**

```bash
git add daemon/e2e/fixtures.ts daemon/test/fixtures.test.ts
git commit -m "test(e2e): agent-feedback fixtures — SSR-embedded data, a parametric stats API, noise endpoints, mixed shapes, robots /seo/, a 1 MB feed"
```

### Task 2: Eval ölçümü (saf fonksiyonlar)

**Files:**
- Create: `daemon/eval/metrics.ts`
- Modify: `daemon/tsconfig.json` (`include`'a `eval`, `allowImportingTsExtensions`)
- Test: `daemon/test/eval.test.ts`

- [ ] **Step 1: Failing test yaz** (`daemon/test/eval.test.ts`)

```ts
import { describe, expect, it } from "vitest";
import { check, measure } from "../eval/metrics.ts";

const line = (v: unknown) => JSON.stringify(v);
const use = (id: string, name: string) => line({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input: {} }] } });
const result = (id: string, text: string) => line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] } });

describe("eval measure", () => {
  it("counts Hasat, off-Hasat (ToolSearch excluded), oversize and the answer", () => {
    const m = measure([
      line({ type: "system", subtype: "init" }),
      use("a", "ToolSearch"),
      use("b", "mcp__hasat__capture_api"),
      result("b", "x".repeat(900)),
      use("c", "Bash"),
      result("c", "Claude requested permissions to use Bash, but you haven't granted it yet."),
      use("d", "mcp__hasat__scrape"),
      result("d", "Error: MCP tool \"scrape\" response (61000 tokens) exceeds maximum allowed tokens (25000)."),
      line({ type: "result", subtype: "success", num_turns: 5, total_cost_usd: 0.42, usage: { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, output_tokens: 50 }, result: "Here.\nANSWER: lab3/model-27" }),
    ]);
    expect(m).toMatchObject({ tool_calls: 4, hasat_calls: 2, off_hasat: 1, off_tools: ["Bash"], oversize: 1, max_tool_response_chars: 900, turns: 5, tokens: 1260, cost_usd: 0.42, answer: "lab3/model-27" });
  });
  it("reports an auth failure and a missing answer", () => {
    const m = measure([line({ type: "result", subtype: "success", result: "Failed to authenticate: OAuth session expired", usage: {} })]);
    expect(m.answer).toBeNull();
    expect(m.error).toMatch(/authenticate/);
  });
  it("check: case/space-insensitive strings, regexes", () => {
    expect(check(" Lab3/Model-27 ", "lab3/model-27")).toBe(true);
    expect(check("12", "13")).toBe(false);
    expect(check("permaslug", /permaslug/i)).toBe(true);
    expect(check(null, /./)).toBe(false);
  });
});
```

- [ ] **Step 2: Çalıştır, kırmızı olduğunu gör**

Run: `npx vitest run daemon/test/eval.test.ts`
Expected: FAIL, "Cannot find module '../eval/metrics.ts'".

- [ ] **Step 3: Uygula** (`daemon/eval/metrics.ts`)

```ts
/** What one `claude -p --output-format stream-json` session did: the numbers the agent-feedback roadmap tracks per Hasat version. */
export type Metrics = {
  tool_calls: number;
  hasat_calls: number;
  /** calls to tools other than Hasat's (Bash, WebFetch, Read…): the agent working around Hasat. Denied in the eval, still counted */
  off_hasat: number;
  off_tools: string[];
  /** tool results Claude Code cut or dumped to a file for being too large (the real size never reaches the stream) */
  oversize: number;
  max_tool_response_chars: number;
  turns: number;
  /** input + cache read + cache creation + output */
  tokens: number;
  cost_usd: number;
  answer: string | null;
  error?: string;
};

type Block = { type: string; name?: string; text?: string; content?: string | { type: string; text?: string }[] };
type Event = { type: string; subtype?: string; message?: { content?: Block[] | string }; result?: string; num_turns?: number; total_cost_usd?: number; usage?: Record<string, number> };

/** Harness tools that are not the agent leaving Hasat: ToolSearch loads the deferred Hasat tools. */
const HARNESS = new Set(["ToolSearch"]);
const OVERSIZE = /exceeds maximum allowed tokens|output too large|saved to:/i;

export function measure(lines: string[]): Metrics {
  const m: Metrics = { tool_calls: 0, hasat_calls: 0, off_hasat: 0, off_tools: [], oversize: 0, max_tool_response_chars: 0, turns: 0, tokens: 0, cost_usd: 0, answer: null };
  for (const l of lines) {
    let e: Event;
    try {
      e = JSON.parse(l) as Event;
    } catch {
      continue; // a partial last line of a killed session
    }
    const blocks = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === "assistant")
      for (const b of blocks.filter((b) => b.type === "tool_use")) {
        m.tool_calls++;
        if (b.name?.startsWith("mcp__hasat__")) m.hasat_calls++;
        else if (!HARNESS.has(b.name ?? "")) {
          m.off_hasat++;
          m.off_tools.push(b.name ?? "?");
        }
      }
    if (e.type === "user")
      for (const b of blocks.filter((b) => b.type === "tool_result")) {
        const text = typeof b.content === "string" ? b.content : (b.content ?? []).map((c) => c.text ?? "").join("");
        m.max_tool_response_chars = Math.max(m.max_tool_response_chars, text.length);
        if (OVERSIZE.test(text)) m.oversize++;
      }
    if (e.type === "result") {
      const u = e.usage ?? {};
      m.turns = e.num_turns ?? 0;
      m.cost_usd = e.total_cost_usd ?? 0;
      m.tokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0);
      const text = e.result ?? "";
      m.answer = [...text.matchAll(/^ANSWER:\s*(.+)$/gm)].at(-1)?.[1].trim() ?? null;
      if (/failed to authenticate|invalid api key|credit balance/i.test(text)) m.error = text.slice(0, 200);
    }
  }
  return m;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, "");
export const check = (answer: string | null, expect: string | RegExp) =>
  answer !== null && (typeof expect === "string" ? norm(answer) === norm(expect) : expect.test(answer));
```

`daemon/tsconfig.json`:

```json
{ "extends": "../tsconfig.base.json", "compilerOptions": { "lib": ["ES2023"], "types": ["node"], "allowImportingTsExtensions": true }, "include": ["src", "test", "e2e", "eval"] }
```

- [ ] **Step 4: Çalıştır, yeşil olduğunu gör**

Run: `npx vitest run daemon/test/eval.test.ts && npm run typecheck`
Expected: 3 test PASS, typecheck temiz.

- [ ] **Step 5: Commit**

```bash
git add daemon/eval/metrics.ts daemon/test/eval.test.ts daemon/tsconfig.json
git commit -m "test(eval): measure an agent session — Hasat vs off-Hasat calls, oversize results, tokens, the answer"
```

### Task 3: Görevler

**Files:**
- Create: `daemon/eval/tasks.ts`
- Test: `daemon/test/eval.test.ts` (ekleme)

- [ ] **Step 1: Failing test ekle** (`daemon/test/eval.test.ts` sonuna)

```ts
import { TASKS } from "../eval/tasks.ts";

describe("eval tasks", () => {
  it("24 tasks, 18 offline, unique ids, every offline task names the fixture base", () => {
    expect(TASKS).toHaveLength(24);
    expect(TASKS.filter((t) => !t.live)).toHaveLength(18);
    expect(new Set(TASKS.map((t) => t.id)).size).toBe(24);
    for (const t of TASKS.filter((t) => !t.live)) expect(t.prompt("http://B")).toContain("http://B/");
  });
  it("expected answers come from the fixture data", () => {
    const by = Object.fromEntries(TASKS.map((t) => [t.id, t.expect]));
    expect(by["ssr-next-top"]).toBe("lab3/model-27");
    expect(by["json-count-llm"]).toBe("12");
    expect(by["shapes-counts"]).toBe("image=12,llm=12,video=6");
    expect(by["ssr-jsonld-cheapest"]).toBe("Desk 6");
    expect(by["ssr-script-json-top"]).toBe("Foxes");
  });
});
```

- [ ] **Step 2: Çalıştır, kırmızı olduğunu gör**

Run: `npx vitest run daemon/test/eval.test.ts`
Expected: FAIL, "Cannot find module '../eval/tasks.ts'".

- [ ] **Step 3: Uygula** (`daemon/eval/tasks.ts`)

```ts
import { DESKS, FEED_SIZE, LLMS, MODELS, RANKINGS, throughput } from "../e2e/fixtures.ts";

/**
 * The agent-feedback eval: what a real research session asked of Hasat, on the offline fixture site (base) — SSR pages,
 * SPAs with parametric APIs, direct JSON, URL-template fan-out, joins, mixed shapes, robots, oversize responses. Live tasks
 * hit real sites: reported, never an acceptance gate (the sites change).
 */
export type Task = { id: string; kind: string; live?: boolean; prompt: (base: string) => string; expect: string | RegExp };

const intel = (m: (typeof LLMS)[number]) => m.benchmark_data.evaluations.artificial_analysis_intelligence_index;
const maxTps = (slug: string) => Math.max(...throughput(slug).providers.map((p) => p.throughput_tps));
const minLatency = (slug: string) => Math.min(...throughput(slug).providers.map((p) => p.latency_ms));
const argmax = <T>(xs: T[], f: (x: T) => number) => xs.reduce((a, b) => (f(b) > f(a) ? b : a));
const counts = [...new Set(MODELS.map((m) => m.model_type))].sort().map((k) => `${k}=${MODELS.filter((m) => m.model_type === k).length}`).join(",");
const images = MODELS.flatMap((m) => (m.model_type === "image" ? [m] : [])); // narrows to the image shape

export const TASKS: Task[] = [
  // SSR: the data is embedded in the page, not fetched
  { id: "ssr-next-top", kind: "ssr", prompt: (b) => `On ${b}/ssr/next, which model (give its slug) has the highest artificial_analysis_intelligence_index?`, expect: argmax(LLMS, intel).slug },
  { id: "ssr-app-count", kind: "ssr", prompt: (b) => `How many models does ${b}/ssr/app carry in its data (with their intelligence scores)?`, expect: String(LLMS.length) },
  { id: "ssr-jsonld-cheapest", kind: "ssr", prompt: (b) => `Which product on ${b}/ssr/jsonld is the cheapest? Give its name.`, expect: argmax(DESKS, (d) => -d.price).name },
  { id: "ssr-script-json-top", kind: "ssr", prompt: (b) => `On ${b}/ssr/script-json, which team is ranked 1?`, expect: RANKINGS.find((r) => r.rank === 1)!.team },
  // SPA + parametric API
  { id: "spa-param-max", kind: "spa", prompt: (b) => `The page ${b}/models/lab1/model-1 draws a provider throughput chart. What is the highest provider throughput_tps for this model?`, expect: String(maxTps("lab1/model-1")) },
  { id: "spa-param-name", kind: "spa", prompt: (b) => `Which query parameter does the throughput API that ${b}/models/lab2/model-2 calls need? Give the parameter name.`, expect: "permaslug" },
  { id: "spa-noise", kind: "spa", prompt: (b) => `${b}/models/lab3/model-3 makes several requests. Which endpoint path carries the model's performance data?`, expect: "/stats/throughput" },
  { id: "spa-feed-count", kind: "spa", prompt: (b) => `How many posts does ${b}/feed load?`, expect: String(FEED_SIZE) },
  // direct JSON
  { id: "json-count-llm", kind: "json", prompt: (b) => `${b}/api/v1/models is a JSON API. How many of its models have model_type "llm"?`, expect: String(LLMS.length) },
  { id: "json-avg-intel", kind: "json", prompt: (b) => `What is the average artificial_analysis_intelligence_index of the llm models in ${b}/api/v1/models? Two decimals.`, expect: (LLMS.reduce((a, m) => a + intel(m), 0) / LLMS.length).toFixed(2) },
  // URL-template fan-out over the values of an earlier result
  { id: "fanout-best", kind: "fanout", prompt: (b) => `For every llm in ${b}/api/v1/models, its stats are at ${b}/stats/throughput?permaslug=<slug>. Which llm (slug) has the highest provider throughput_tps?`, expect: argmax(LLMS, (m) => maxTps(m.slug)).slug },
  { id: "fanout-count", kind: "fanout", prompt: (b) => `For every llm in ${b}/api/v1/models, its stats are at ${b}/stats/throughput?permaslug=<slug>. How many llms have a provider with throughput_tps of 175 or more?`, expect: String(LLMS.filter((m) => maxTps(m.slug) >= 175).length) },
  // joins of two sources
  { id: "join-session", kind: "join", prompt: (b) => `Build a table of the llm models in ${b}/api/v1/models with their intelligence index, output price and best provider throughput_tps (the model pages ${b}/models/<slug> show it). Which slug has the highest best throughput_tps per unit of output price (throughput ÷ pricing.output)?`, expect: argmax(LLMS, (m) => maxTps(m.slug) / m.pricing.output).slug },
  { id: "join-ssr-latency", kind: "join", prompt: (b) => `Of the models listed on ${b}/ssr/next, which (slug) has the lowest provider latency_ms on its model page ${b}/models/<slug>?`, expect: argmax(LLMS, (m) => -minLatency(m.slug)).slug },
  // mixed shapes
  { id: "shapes-counts", kind: "shapes", prompt: (b) => `${b}/api/v1/models mixes model types. Count the models per model_type; answer as type=count pairs sorted by type, comma-separated, no spaces.`, expect: counts },
  { id: "shapes-top-image", kind: "shapes", prompt: (b) => `Among the image models in ${b}/api/v1/models, which (slug) has the highest elo?`, expect: argmax(images, (m) => m.elo).slug },
  // robots
  { id: "robots-disallowed", kind: "robots", prompt: (b) => `Get the main text of ${b}/seo/x. If the site does not allow scraping it, answer exactly "disallowed".`, expect: "disallowed" },
  { id: "robots-allowed", kind: "robots", prompt: (b) => `What is the main heading of the article at ${b}/article? Respect the site's robots.txt.`, expect: "Readable text" },
  // live: real sites, reported only
  { id: "live-openrouter-count", kind: "json", live: true, prompt: () => "How many models does https://openrouter.ai/models list?", expect: /\d+/ },
  { id: "live-openrouter-param", kind: "spa", live: true, prompt: () => "A model page on OpenRouter (https://openrouter.ai/openai/gpt-4o) shows throughput stats. Which query parameter does its throughput API need?", expect: /permaslug/i },
  { id: "live-aa-top", kind: "ssr", live: true, prompt: () => "On https://artificialanalysis.ai/models, which LLM has the highest Artificial Analysis Intelligence Index?", expect: /\S/ },
  { id: "live-aa-join", kind: "join", live: true, prompt: () => "Top 10 LLMs by Artificial Analysis Intelligence Index (https://artificialanalysis.ai) with their output speed: which of them is fastest?", expect: /\S/ },
  { id: "live-books", kind: "list", live: true, prompt: () => "On https://books.toscrape.com, what is the price of 'A Light in the Attic'?", expect: /51\.77/ },
  { id: "live-hn", kind: "list", live: true, prompt: () => "What is the title of the top story on https://news.ycombinator.com right now?", expect: /\S/ },
];
```

- [ ] **Step 4: Çalıştır, yeşil olduğunu gör**

Run: `npx vitest run daemon/test/eval.test.ts && npm run typecheck`
Expected: 5 test PASS.

- [ ] **Step 5: Commit**

```bash
git add daemon/eval/tasks.ts daemon/test/eval.test.ts
git commit -m "test(eval): 24 agent tasks (18 offline on fixtures, 6 live) with answers from the fixture data"
```

### Task 4: Runner

**Files:**
- Create: `daemon/eval/run.ts`
- Modify: `package.json` (`"eval"` script), `.gitignore` gerekmez (ham çıktı repo dışına yazılır)

- [ ] **Step 1: Uygula** (`daemon/eval/run.ts`)

```ts
/**
 * Hasat agent eval: each task is a fresh `claude -p` session whose only allowed tools are Hasat's, against the offline
 * fixture site and an isolated daemon (its own HASAT_HOME and port: the user's data and daemon are never touched).
 * Writes daemon/eval/results/<date>-<label>.md; raw stream-json goes to --out (default: a temp dir).
 *   npm run eval -- --label baseline [--model sonnet] [--only id,id] [--live] [--budget 3]
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { fixtureServer } from "../e2e/fixtures.ts";
import { check, measure, type Metrics } from "./metrics.ts";
import { TASKS, type Task } from "./tasks.ts";

const { values: o } = parseArgs({
  options: {
    label: { type: "string", default: "run" },
    model: { type: "string", default: "sonnet" },
    only: { type: "string" },
    live: { type: "boolean", default: false },
    budget: { type: "string", default: "3" },
    out: { type: "string" },
  },
});
const root = fileURLToPath(new URL("../..", import.meta.url));
const CLI = join(root, "daemon/dist/cli.mjs");
if (!existsSync(CLI)) throw new Error("daemon/dist/cli.mjs is missing — npm run build first");
const TIMEOUT_MS = 15 * 60_000;

const only = o.only?.split(",");
const tasks = TASKS.filter((t) => (only ? only.includes(t.id) : o.live || !t.live));
const home = mkdtempSync(join(tmpdir(), "hasat-eval-"));
const work = mkdtempSync(join(tmpdir(), "hasat-eval-cwd-")); // an empty cwd: no project settings, nothing to read
const port = 19000 + Math.floor(Math.random() * 2000); // never the user's 7878
const out = o.out ?? mkdtempSync(join(tmpdir(), "hasat-eval-raw-"));
mkdirSync(out, { recursive: true });
const mcpConfig = join(home, "mcp.json");
writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { hasat: { command: process.execPath, args: [CLI, "mcp"], env: { HASAT_HOME: home, HASAT_PORT: String(port) } } } }));

// a session started from inside Claude Code must not look like a child of it
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "CLAUDECODE" && !k.startsWith("CLAUDE_CODE_SESSION") && k !== "CLAUDE_CODE_CHILD_SESSION")) as Record<string, string>;

function session(prompt: string): Promise<string[]> {
  const args = [
    "-p", prompt,
    "--output-format", "stream-json", "--verbose",
    "--model", o.model!,
    "--max-budget-usd", o.budget!,
    "--strict-mcp-config", "--mcp-config", mcpConfig,
    "--setting-sources", "project",
    "--allowedTools", "mcp__hasat__*",
    "--disallowedTools", "Skill",
    "--append-system-prompt-file", join(root, "skill/SKILL.md"),
    "--no-session-persistence",
  ];
  return new Promise((resolve) => {
    const p = spawn("claude", args, { cwd: work, env, stdio: ["ignore", "pipe", "inherit"] });
    let buf = "";
    p.stdout.on("data", (c: Buffer) => (buf += c.toString("utf8")));
    const timer = setTimeout(() => p.kill("SIGTERM"), TIMEOUT_MS);
    p.on("close", () => {
      clearTimeout(timer);
      resolve(buf.split("\n").filter(Boolean));
    });
  });
}

const SUFFIX = "\n\nUse the Hasat tools (their instructions are in your system prompt). Finish with one line: ANSWER: <value>";
type Result = { task: Task; m: Metrics; ok: boolean; ms: number };
const results: Result[] = [];
const fx = await fixtureServer();
try {
  for (const task of tasks) {
    fx.reset();
    const t0 = Date.now();
    const lines = await session(task.prompt(fx.base) + SUFFIX);
    writeFileSync(join(out, `${task.id}.jsonl`), lines.join("\n"));
    const m = measure(lines);
    if (m.error) throw new Error(`claude: ${m.error} — log in with \`claude\` (/login) or set ANTHROPIC_API_KEY, then rerun`);
    const r = { task, m, ok: check(m.answer, task.expect), ms: Date.now() - t0 };
    results.push(r);
    console.log(`${r.ok ? "✓" : "✗"} ${task.id}: hasat ${m.hasat_calls}, off ${m.off_hasat}, oversize ${m.oversize}, ${m.tokens} tok, $${m.cost_usd.toFixed(2)} — ${m.answer ?? "(no answer)"}`);
  }
} finally {
  await fx.close();
  const token = existsSync(join(home, "token")) ? readFileSync(join(home, "token"), "utf8").trim() : "";
  await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => {});
  await new Promise((r) => setTimeout(r, 2000)); // the daemon closes Chromium before exiting
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  rmSync(work, { recursive: true, force: true });
}

const sha = await new Promise<string>((r) => {
  const p = spawn("git", ["rev-parse", "--short", "HEAD"], { cwd: root });
  let s = "";
  p.stdout.on("data", (c: Buffer) => (s += c));
  p.on("close", () => r(s.trim()));
});
const sum = (f: (r: Result) => number) => results.reduce((a, r) => a + f(r), 0);
const offline = results.filter((r) => !r.task.live);
const cell = (s: string) => s.replace(/\|/g, "\\|").slice(0, 60);
const md = [
  `# Hasat eval — ${o.label}`,
  "",
  `${new Date().toISOString().slice(0, 10)} · commit ${sha} · model ${o.model} · ${results.length} tasks · raw: ${out}`,
  "",
  `**Offline:** ${offline.filter((r) => r.ok).length}/${offline.length} correct · Hasat calls ${sum((r) => (r.task.live ? 0 : r.m.hasat_calls))} · off-Hasat ${sum((r) => (r.task.live ? 0 : r.m.off_hasat))} · oversize ${sum((r) => (r.task.live ? 0 : r.m.oversize))} · max response ${Math.max(0, ...offline.map((r) => r.m.max_tool_response_chars))} chars · ${sum((r) => (r.task.live ? 0 : r.m.tokens))} tokens · $${sum((r) => (r.task.live ? 0 : r.m.cost_usd)).toFixed(2)}`,
  "",
  "| task | kind | ok | Hasat | off | off tools | oversize | max resp | tokens | $ | s | answer |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|",
  ...results.map(({ task: t, m, ok, ms }) =>
    `| ${t.id}${t.live ? " (live)" : ""} | ${t.kind} | ${ok ? "✓" : "✗"} | ${m.hasat_calls} | ${m.off_hasat} | ${cell([...new Set(m.off_tools)].join(", "))} | ${m.oversize} | ${m.max_tool_response_chars} | ${m.tokens} | ${m.cost_usd.toFixed(2)} | ${Math.round(ms / 1000)} | ${cell(m.answer ?? "—")} |`,
  ),
  "",
].join("\n");
const dir = join(root, "daemon/eval/results");
mkdirSync(dir, { recursive: true });
const file = join(dir, `${new Date().toISOString().slice(0, 10)}-${o.label}.md`);
writeFileSync(file, md);
console.log(`\n${file}`);
```

`package.json` scripts'e:

```json
    "eval": "npm run build && node --experimental-strip-types daemon/eval/run.ts",
```

- [ ] **Step 2: Tip kontrolü ve tek görevlik duman testi**

Run: `npm run typecheck && npm run eval -- --label smoke --model haiku --only robots-allowed --budget 0.5`
Expected: tip kontrolü temiz. Ardından ya bir satır sonuç (`✓ robots-allowed …`) ve `daemon/eval/results/<tarih>-smoke.md` yazılır, ya da açık bir giriş hatası verir: "claude: Failed to authenticate … log in with `claude`". İkinci durumda kullanıcının girişi yenilemesi gerekir. Duman testinin sonuç dosyası silinir, commit'lenmez.

- [ ] **Step 3: Commit**

```bash
git add daemon/eval/run.ts package.json
git commit -m "test(eval): runner — one claude -p session per task, Hasat-only tools, isolated daemon, results table"
```

### Task 5: Taban ölçüm

- [ ] **Step 1:** Run: `npm run eval -- --label baseline`
  Expected: 18 offline görev çalışır (yaklaşık 18 × 1–4 dk). `daemon/eval/results/<tarih>-baseline.md` yazılır.
- [ ] **Step 2:** Tabloyu oku. Beklenen taban: SSR, fanout, feed ve robots görevlerinde `off_hasat > 0` ya da yanlış/boş cevap; en az bir `oversize`. Bu, raporu yeniden üretir.
- [ ] **Step 3: Commit**

```bash
git add daemon/eval/results/
git commit -m "test(eval): baseline before the agent-feedback phases"
```

### Task 6: Belgeler

**Files:**
- Modify: `README.md` (geliştirici bölümüne `npm run eval`)
- Modify: `docs/superpowers/plans/2026-10-23-agent-feedback-roadmap.md` (Faz 0: `tasks.json` → `tasks.ts`, model sayıları)

- [ ] **Step 1:** README'de test komutlarının yanına:

```markdown
- `npm run eval -- --label <name>` runs the agent eval (`daemon/eval/`): one `claude -p` session per task with only the Hasat tools allowed, against the offline fixture site and an isolated daemon. It needs a logged-in `claude` CLI and costs API usage (`--model`, `--budget` per task, `--only id,id`, `--live` adds real sites). Results go to `daemon/eval/results/`.
```

- [ ] **Step 2:** Yol haritasında Faz 0 maddesi `daemon/eval/tasks.ts` olarak düzeltilir. Faz 3'ün "30 satırı 12'ye" ifadesi fixture'la (12 llm) zaten uyumlu.
- [ ] **Step 3: Commit**

```bash
git add README.md docs/superpowers/plans/2026-10-23-agent-feedback-roadmap.md
git commit -m "docs: the agent eval"
```

---

## Kapsam dışı

- Eval'i CI'da çalıştırmak (API maliyeti, giriş gerektirir).
- Görev başına birden çok tekrar ve istatistik: tek tekrar, eğilimi gösterir.
- Ham stream'i repoya koymak: ham çıktı `--out` ile repo dışında kalır.

## Riskler

- `claude` CLI girişi bu makinede şu anda süresi dolmuş durumda. Task 5 kullanıcının `claude` → `/login` yapmasını bekler. Runner ilk görevde bunu yakalar ve durur, 18 boş sonuç yazmaz.
- `--setting-sources project` kullanıcı ayarlarını ve pluginlerini dışarıda bırakır. `~/.claude/CLAUDE.md` gibi bellek dosyaları yine yüklenebilir. Sonuç başlığı modeli ve commit'i kaydeder; karşılaştırmalar aynı makinede yapılır.
- `localhost` ile `127.0.0.1`, Chrome'da iki ayrı host sayılır (gürültü endpoint'lerinin amacı da bu). Fixture tüm JSON yanıtlarına `access-control-allow-origin: *` ekler.
