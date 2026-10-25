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
      { [NET_TAG]: true, url: "https://shop.test/api/huge", method: "POST", status: 200, skipped: "too_large", bytes: expect.any(Number), content_type: "text/plain;charset=UTF-8", json_like: true },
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

  describe("a response too big to keep says whether it looks like JSON (its first non-space byte is { or [)", () => {
    const stubOf = (win: ReturnType<typeof fakeWin>) => (win.postMessage.mock.calls.map((c) => c[0]) as Record<string, unknown>[]).find((m) => m.skipped === "too_large");
    const enc = (s: string) => new TextEncoder().encode(s);
    /** a body that starts with `head` and goes on in 64 KB chunks of spaces up to `size`: bigger than the cap */
    const body = (head: Uint8Array | string, size = 1_300_000) => {
      const chunks: Uint8Array[] = [typeof head === "string" ? enc(head) : head];
      for (let left = size - chunks[0].length; left > 0; left -= 65_536) chunks.push(new Uint8Array(Math.min(left, 65_536)).fill(32));
      let k = 0;
      return new ReadableStream<Uint8Array>({
        pull(c) {
          if (k < chunks.length) c.enqueue(chunks[k++]);
          else c.close();
        },
      });
    };
    const run = async (make: () => Response) => {
      const win = fakeWin((async () => make()) as typeof fetch, class {});
      installNetHook(win);
      await win.fetch("https://s.test/blob");
      await new Promise((r) => setTimeout(r, 80));
      return stubOf(win);
    };
    const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    it("a fetch with a content-length over the cap: its first bytes are read, and only those", async () => {
      const big = (head: Uint8Array | string) => () => new Response(body(head), { headers: { "content-length": "1300000", "content-type": "application/octet-stream" } });
      expect((await run(big('{"items":[')))?.json_like).toBe(true);
      expect((await run(big("  \n[1,2")))?.json_like).toBe(true); // leading white space
      expect((await run(big(new Uint8Array([0xef, 0xbb, 0xbf, 0x7b]))))?.json_like).toBe(true); // a BOM, then {
      expect((await run(big(PNG)))?.json_like).toBe(false);
      expect((await run(big("<!doctype html>")))?.json_like).toBe(false);
      expect((await run(big("#EXTM3U")))?.json_like).toBe(false);
    });

    it("a fetch without a content-length that passes the cap while it is read", async () => {
      expect((await run(() => new Response(body('{"a":"')))) ?.json_like).toBe(true);
      expect((await run(() => new Response(body(PNG))))?.json_like).toBe(false);
    });

    it("a body that cannot be peeked, or is only white space so far, says nothing: the content type and the URL decide then", async () => {
      const win = fakeWin((async () => ({ url: "https://s.test/blob", status: 200, headers: new Headers({ "content-length": "1300000" }), clone: () => ({ body: null }) })) as unknown as typeof fetch, class {});
      installNetHook(win);
      await win.fetch("https://s.test/blob");
      await new Promise((r) => setTimeout(r, 30));
      const stub = stubOf(win);
      expect(stub).toMatchObject({ skipped: "too_large" });
      expect("json_like" in (stub ?? {})).toBe(false);
      expect("json_like" in ((await run(() => new Response(body(" "))))! ?? {})).toBe(false);
    });

    it("an XMLHttpRequest over the cap: the text it holds says", () => {
      class FakeXHR extends EventTarget {
        responseType = "";
        responseText = "";
        responseURL = "https://s.test/x";
        status = 200;
        open() {}
        getResponseHeader() {
          return "text/plain";
        }
        send() {
          this.dispatchEvent(new Event("loadend"));
        }
      }
      for (const [text, want] of [[`{"a":"${"x".repeat(1_100_000)}"}`, true], [`${"\u0000".repeat(1_100_000)}`, false]] as const) {
        const win = fakeWin(window.fetch, FakeXHR);
        installNetHook(win);
        const x = new (win.XMLHttpRequest as unknown as typeof FakeXHR)() as unknown as XMLHttpRequest;
        x.open("GET", "/x");
        (x as unknown as { responseText: string }).responseText = text;
        x.send();
        expect(stubOf(win)?.json_like, text.slice(0, 5)).toBe(want);
      }
    });

    it("a stub that is not too_large carries no json_like", async () => {
      const win = fakeWin((async () => new Response("<html></html>", { status: 200 })) as typeof fetch, class {});
      installNetHook(win);
      await win.fetch("https://s.test/page");
      await new Promise((r) => setTimeout(r, 30));
      expect(win.postMessage.mock.calls[0][0]).not.toHaveProperty("json_like");
    });
  });
});
