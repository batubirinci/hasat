import { afterAll, describe, expect, it, vi } from "vitest";
import { installNetHook, NET_TAG } from "../src/core/nethook";

describe("installNetHook", () => {
  const replies: Record<string, string> = {
    "https://shop.test/api/items?page=1": '{"data":{"items":[{"id":1}]}}',
    "https://shop.test/page.html": "<html></html>",
    "https://shop.test/api/huge": `{"a":"${"x".repeat(1_100_000)}"}`,
  };
  const realFetch = window.fetch;
  afterAll(() => {
    window.fetch = realFetch;
  });

  it("reports JSON fetch responses (≤ 1 MB) once and hands the page its response untouched", async () => {
    window.fetch = (async (input: RequestInfo | URL) => new Response(replies[String(input)] ?? "", { status: 200 })) as typeof fetch;
    const posted = vi.spyOn(window, "postMessage").mockImplementation(() => {});
    installNetHook(window);
    installNetHook(window); // registered twice (two captures): must not report twice
    const res = await window.fetch("https://shop.test/api/items?page=1");
    expect(await res.json()).toEqual({ data: { items: [{ id: 1 }] } });
    await window.fetch("https://shop.test/page.html");
    await window.fetch("https://shop.test/api/huge", { method: "post" });
    await vi.waitFor(() => expect(posted).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(posted.mock.calls.map((c) => c[0])).toEqual([{ [NET_TAG]: true, url: "https://shop.test/api/items?page=1", method: "GET", status: 200, body: { data: { items: [{ id: 1 }] } } }]);
    posted.mockRestore();
  });
});
