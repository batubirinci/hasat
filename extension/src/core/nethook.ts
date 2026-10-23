/** Marks the hook's postMessage records, and a window that is already hooked. */
export const NET_TAG = "__hasatnet";
/** The window event countPending fires with the number of requests in flight (a number crosses from MAIN to ISOLATED). */
export const PENDING_EVENT = "__hasatpending";

/**
 * MAIN world, injected with executeScript({func}) before each scroll, so self-contained: counts the page's fetch and XHR
 * requests in flight and fires `event` on window at every start and end. Once per page.
 */
export function countPending(event: string): void {
  const w = window as unknown as Record<string, unknown>;
  if (w[event]) return;
  w[event] = true;
  let pending = 0;
  const bump = (d: number) => {
    pending += d;
    dispatchEvent(new CustomEvent(event, { detail: pending }));
  };
  const fetch0 = window.fetch;
  window.fetch = ((...a: Parameters<typeof fetch>) => {
    bump(1);
    return fetch0.apply(window, a).finally(() => bump(-1));
  }) as typeof fetch;
  const send0 = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    bump(1);
    const done = () => bump(-1);
    this.addEventListener("loadend", done, { once: true });
    try {
      return send0.call(this, body);
    } catch (e) {
      this.removeEventListener("loadend", done);
      done();
      throw e;
    }
  };
}
export const MAX_BODY = 1_000_000;
const MAX_RECORDS = 200;

/** The body as text, or null with the bytes read once it passes MAX_BODY (the read is cancelled: a tee'd clone must not buffer the rest). */
async function cappedText(body: ReadableStream<Uint8Array> | null): Promise<{ text: string | null; bytes: number }> {
  if (!body) return { text: "", bytes: 0 };
  const reader = body.getReader();
  const dec = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { text: text + dec.decode(), bytes: size };
    size += value.length;
    if (size > MAX_BODY) {
      // not awaited: a tee'd branch's cancel settles only once the page's branch is done too
      reader.cancel().catch(() => {});
      return { text: null, bytes: size };
    }
    text += dec.decode(value, { stream: true });
  }
}

/**
 * Wraps the page's fetch and XMLHttpRequest and posts each JSON response (≤ 1 MB, ≤ 200 per page) with window.postMessage
 * for the ISOLATED relay (content/netrelay.ts); a response it skips (over 1 MB, not JSON) is posted as a stub without
 * its body, so capture_api can say what it did not keep. Runs in the MAIN world at document_start, before the page's
 * own scripts. The page gets its responses unchanged: fetch hands it the original and reads a clone.
 */

export function installNetHook(win: Window & typeof globalThis): void {
  const flags = win as unknown as Record<string, boolean>;
  if (flags[NET_TAG]) return;
  flags[NET_TAG] = true;
  let n = 0;
  let stubs = 0;
  const stub = (url: string, method: string, status: number, skipped: "too_large" | "not_json", bytes: number, type: string) => {
    if (stubs++ < MAX_RECORDS) win.postMessage({ [NET_TAG]: true, url, method, status, skipped, bytes, content_type: type }, "*");
  };
  /** text null = cut off past MAX_BODY after bytes */
  const report = (url: string, method: string, status: number, text: string | null, type: string, bytes = text?.length ?? 0) => {
    if (text === null || text.length > MAX_BODY) return stub(url, method, status, "too_large", bytes, type);
    let body: unknown;
    try {
      body = /^\s*[[{]/.test(text) ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    if (body === undefined) return stub(url, method, status, "not_json", bytes, type);
    if (n++ < MAX_RECORDS) win.postMessage({ [NET_TAG]: true, url, method, status, body }, "*");
  };
  const abs = (u: string) => {
    try {
      return new URL(u, win.location.href).href;
    } catch {
      return u;
    }
  };

  const fetch0 = win.fetch;
  win.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await fetch0.call(win, input, init);
    const req = typeof input === "object" && "method" in input ? input : null; // a Request
    const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
    const url = res.url || abs(typeof input === "string" ? input : req ? req.url : String(input));
    const type = res.headers.get("content-type") ?? "";
    const length = Number(res.headers.get("content-length") ?? 0);
    if (length > MAX_BODY) stub(url, method, res.status, "too_large", length, type);
    else cappedText(res.clone().body).then((t) => report(url, method, res.status, t.text, type, t.bytes), () => {});
    return res;
  }) as typeof fetch;

  const proto = win.XMLHttpRequest.prototype;
  const open0 = proto.open;
  const send0 = proto.send;
  const meta = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
  proto.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    meta.set(this, { method: String(method).toUpperCase(), url: abs(String(url)) });
    return (open0 as (...a: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof proto.open;
  proto.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    const onEnd = () => {
      const m = meta.get(this);
      if (!m) return;
      const t = this.responseType === "" || this.responseType === "text" ? this.responseText : this.responseType === "json" ? JSON.stringify(this.response) : "";
      report(this.responseURL || m.url, m.method, this.status, t ?? "", this.getResponseHeader?.("content-type") ?? "");
    };
    this.addEventListener("loadend", onEnd, { once: true }); // once per send: a reused XHR must not report twice
    try {
      return send0.call(this, body);
    } catch (e) {
      this.removeEventListener("loadend", onEnd);
      throw e;
    }
  };
}
