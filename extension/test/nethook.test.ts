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

  it("reports JSON fetch responses (≤ 1 MB) once, a stub for one it skips (not JSON, over 1 MB), and hands the page its response untouched", async () => {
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
    expect(posted.mock.calls.map((c) => c[0])).toEqual([
      { [NET_TAG]: true, url: "https://shop.test/api/items?page=1", method: "GET", status: 200, body: { data: { items: [{ id: 1 }] } } },
      { [NET_TAG]: true, url: "https://shop.test/page.html", method: "GET", status: 200, skipped: "not_json", bytes: 13, content_type: "text/plain;charset=UTF-8" },
      { [NET_TAG]: true, url: "https://shop.test/api/huge", method: "POST", status: 200, skipped: "too_large", bytes: expect.any(Number), content_type: "text/plain;charset=UTF-8" },
    ]);
    posted.mockRestore();
  });

  // a fresh fake window per test: the hook installs once per window
  const fakeWin = (fetch: typeof window.fetch, XMLHttpRequest: unknown) =>
    ({ location: { href: "https://shop.test/" }, fetch, XMLHttpRequest, postMessage: vi.fn() }) as unknown as Window & typeof globalThis & { postMessage: ReturnType<typeof vi.fn> };

  it("a reused XMLHttpRequest reports each response once", () => {
    class FakeXHR extends EventTarget {
      responseType = "";
      responseText = "";
      responseURL = "";
      status = 200;
      open() {}
      send() {
        this.responseText = '{"n":1}';
        this.dispatchEvent(new Event("loadend"));
      }
    }
    const win = fakeWin(window.fetch, FakeXHR);
    installNetHook(win);
    const x = new (win.XMLHttpRequest as unknown as typeof FakeXHR)() as unknown as XMLHttpRequest;
    for (let i = 0; i < 3; i++) {
      x.open("GET", "/api/n");
      x.send();
    }
    expect(win.postMessage).toHaveBeenCalledTimes(3);
  });

  it("stops reading a fetch clone past 1 MB without content-length; the page still gets the whole body", async () => {
    const chunk = new Uint8Array(64 * 1024).fill(32);
    let pulls = 0;
    const big = () =>
      new Response(
        new ReadableStream({
          pull(c) {
            if (++pulls > 80) c.close(); // 5 MB, chunked
            else c.enqueue(chunk);
          },
        }),
      );
    const win = fakeWin((async () => big()) as typeof fetch, class {});
    installNetHook(win);
    const res = await win.fetch("https://shop.test/api/big");
    await new Promise((r) => setTimeout(r, 50));
    expect(pulls).toBeLessThan(40);
    expect((await res.arrayBuffer()).byteLength).toBe(80 * chunk.length);
    expect(win.postMessage).toHaveBeenCalledWith({ [NET_TAG]: true, url: "https://shop.test/api/big", method: "GET", status: 200, skipped: "too_large", bytes: expect.any(Number), content_type: "" }, "*"); // a stub, no body
  });
});
