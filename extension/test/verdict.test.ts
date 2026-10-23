import { describe, expect, it } from "vitest";
import { captureVerdict, type Endpoint } from "@hasat/shared";

const ep = (o: Partial<Endpoint>): Endpoint => ({ url_pattern: "https://s.test/api/x", method: "GET", count: 1, status: 200, items_path: "$.items", item_count: 0, item_shape: {}, sample: [], ...o });

describe("captureVerdict", () => {
  it("in order: an endpoint with content, embedded data, a skipped big response, content in the HTML, nothing", () => {
    const list = ep({ item_count: 12 });
    const emb = ep({ url_pattern: "embedded:next_data", method: "EMBED", items_path: "$.props.pageProps.models", item_count: 12 });
    const none = { too_large: 0, not_json: 0 };
    expect(captureVerdict({ endpoints: [list], embedded: [emb], page_words: 500, skipped: none })).toMatchObject({ verdict: "api_has_content", suggestion: expect.stringContaining("next_call") });
    expect(captureVerdict({ endpoints: [ep({ page_text_match: 0.6 })], embedded: [], page_words: 10, skipped: none }).verdict).toBe("api_has_content");
    expect(captureVerdict({ endpoints: [ep({ item_count: 1 })], embedded: [emb], page_words: 500, skipped: none })).toMatchObject({
      verdict: "embedded_has_content",
      suggestion: expect.stringContaining("embedded:next_data holds 12 items at $.props.pageProps.models"),
    });
    expect(captureVerdict({ endpoints: [], embedded: [], page_words: 5, skipped: { too_large: 1, not_json: 0, largest: "https://s.test/api/feed" } })).toMatchObject({
      verdict: "response_skipped",
      suggestion: expect.stringContaining('scrape mode json with url "https://s.test/api/feed"'),
    });
    // a list the page barely shows does not win over the response it could not keep (openrouter.ai/models: providers 0.12)
    const providers = ep({ url_pattern: "https://s.test/api/providers", item_count: 97, page_text_match: 0.12 });
    expect(captureVerdict({ endpoints: [providers], embedded: [], page_words: 900, skipped: { too_large: 2, not_json: 0, largest: "https://s.test/api/catalog" } })).toMatchObject({
      verdict: "response_skipped",
      suggestion: expect.stringContaining("https://s.test/api/providers (97 items) matches the page's text only 0.12"),
    });
    expect(captureVerdict({ endpoints: [{ ...providers, page_text_match: 0.4 }], embedded: [], page_words: 900, skipped: { too_large: 1, not_json: 0, largest: "https://s.test/api/catalog" } }).verdict).toBe("api_has_content");
    expect(captureVerdict({ endpoints: [ep({ status: 429, items_path: null })], embedded: [], page_words: 5, skipped: none })).toMatchObject({
      verdict: "endpoint_error",
      suggestion: expect.stringContaining("https://s.test/api/x answered HTTP 429 (rate limited) on this load"),
    });
    expect(captureVerdict({ endpoints: [], embedded: [], page_words: 400, skipped: none })).toMatchObject({ verdict: "content_in_dom", suggestion: expect.stringMatching(/detect_lists|mode list, text or details/) });
    expect(captureVerdict({ endpoints: [], embedded: [], page_words: 20, skipped: none })).toMatchObject({ verdict: "no_content_seen", suggestion: expect.stringMatching(/scroll|click|wait/) });
  });
});
