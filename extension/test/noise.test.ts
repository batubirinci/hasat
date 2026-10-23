import { describe, expect, it } from "vitest";
import { isNoise } from "@hasat/shared";

describe("isNoise", () => {
  it("sign-in, analytics, flags and newsletter calls — on their own hosts or proxied by the site — but not content", () => {
    for (const u of ["https://clerk.example.com/v1/client", "http://localhost:1/v1/environment", "https://api.segment.io/v1/t", "https://s.test/initialize", "https://openrouter.ai/api/frontend/statsig-bootstrap", "https://s.test/newsletter/status", "https://openrouter.ai/api/frontend/v1/private/signup-cf-metadata", "https://openrouter.ai/ingest/i/v0/e/", "https://openrouter.ai/ingest/e/", "https://s.test/ingest/decide"])
      expect(isNoise(u), u).toBe(true);
    for (const u of ["https://openrouter.ai/api/frontend/v1/all-providers", "https://s.test/stats/throughput", "https://s.test/api/v1/models", "https://s.test/api/ingest/jobs", "embedded:next_data"]) expect(isNoise(u), u).toBe(false);
  });
});
