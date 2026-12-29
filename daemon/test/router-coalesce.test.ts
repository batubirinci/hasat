import { describe, expect, it } from "vitest";
import { AdaptiveRouter } from "../src/adaptive_router";

describe("Faz 2: AdaptiveRouter in-flight probe coalescing", () => {
  it("coalesces concurrent cold-start probes for the same (origin, pathPattern) into a single probe", async () => {
    const router = new AdaptiveRouter();
    let probeCalls = 0;
    const probe = async () => {
      probeCalls++;
      await new Promise((r) => setTimeout(r, 30));
      return "fast_http" as const;
    };

    const results = await Promise.all([
      router.coalesceProbe("https://shop.example.com/item/101", probe),
      router.coalesceProbe("https://shop.example.com/item/102", probe),
      router.coalesceProbe("https://shop.example.com/item/103", probe),
      router.coalesceProbe("https://shop.example.com/item/104", probe),
    ]);

    expect(probeCalls).toBe(1);
    expect(results).toEqual(["fast_http", "fast_http", "fast_http", "fast_http"]);
  });

  it("keeps distinct path patterns independent", async () => {
    const router = new AdaptiveRouter();
    let calls = 0;
    const mk = (tag: string) => async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return tag;
    };

    const [a, b] = await Promise.all([
      router.coalesceProbe("https://shop.example.com/docs/intro", mk("docs")),
      router.coalesceProbe("https://shop.example.com/app/dashboard", mk("app")),
    ]);

    expect(calls).toBe(2);
    expect([a, b]).toEqual(["docs", "app"]);
  });
});
