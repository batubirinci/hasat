/** Marks the hook's postMessage records, and a window that is already hooked. */
export const NET_TAG = "__scraper61net";
export const MAX_BODY = 1_000_000;
const MAX_RECORDS = 200;

/**
 * Wraps the page's fetch and XMLHttpRequest and posts each JSON response (≤ 1 MB, ≤ 200 per page) with window.postMessage
 * for the ISOLATED relay (content/netrelay.ts). Runs in the MAIN world at document_start, before the page's own scripts.
 * The page gets its responses unchanged: fetch hands it the original and reads a clone.
 */
/** The body as text, or "" once it passes MAX_BODY bytes (the read is cancelled: a tee'd clone must not buffer the rest). */
async function cappedText(body: ReadableStream<Uint8Array> | null): Promise<string> {
  if (!body) return "";
  const reader = body.getReader();
  const dec = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + dec.decode();
    size += value.length;
    if (size > MAX_BODY) {
      await reader.cancel();
      return "";
    }
    text += dec.decode(value, { stream: true });
  }
}

export function installNetHook(win: Window & typeof globalThis): void {
  const flags = win as unknown as Record<string, boolean>;
  if (flags[NET_TAG]) return;
  flags[NET_TAG] = true;
  let n = 0;
  const report = (url: string, method: string, status: number, text: string) => {
    if (n >= MAX_RECORDS || text.length > MAX_BODY || !/^\s*[[{]/.test(text)) return;
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return;
    }
    n++;
    win.postMessage({ [NET_TAG]: true, url, method, status, body }, "*");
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
    if (Number(res.headers.get("content-length") ?? 0) <= MAX_BODY)
      cappedText(res.clone().body).then((t) => report(url, method, res.status, t), () => {});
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
      report(this.responseURL || m.url, m.method, this.status, t ?? "");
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
