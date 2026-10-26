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
  it("AWS WAF: a 202 challenge (x-amzn-waf-action) without the token, the shots with it", async () => {
    const challenge = await get("/waf/shots");
    expect(challenge.status).toBe(202);
    expect(challenge.headers.get("x-amzn-waf-action")).toBe("challenge");
    expect(await challenge.text()).toContain('<script src="/waf/challenge.js">');
    const shots = await fetch(`${fx.base}/waf/shots`, { headers: { cookie: "aws-waf-token=e2e" } });
    expect(shots.status).toBe(200);
    expect((await shots.text()).match(/class="shot-thumbnail js-thumbnail shot-thumbnail-container"/g)).toHaveLength(8);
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
