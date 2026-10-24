import { existsSync } from "node:fs";
import { join } from "node:path";
import { chromium, type BrowserContext } from "playwright";
import { EXTENSION_ID, type SessionCookie } from "@hasat/shared";
import { env, type Config } from "./config";
import type { Hub, HubConn } from "./hub";

const SAME_SITE = { no_restriction: "None", lax: "Lax", strict: "Strict", unspecified: "Lax" } as const;
/** A Chrome cookie as a Playwright session cookie: no expiry, so Chromium keeps it in memory and never writes it to the profile. */
export const toPlaywrightCookie = (c: SessionCookie) => ({
  name: c.name,
  value: c.value,
  domain: c.domain,
  path: c.path,
  secure: c.secure || c.sameSite === "no_restriction",
  httpOnly: c.httpOnly,
  sameSite: SAME_SITE[c.sameSite] ?? "Lax",
  expires: -1,
});

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const bare = (domain: string) => domain.replace(/^\./, "");
type CookieContext = Pick<BrowserContext, "addCookies" | "clearCookies">;

/**
 * use_session cookies in the one headless context that concurrent runs share: each run removes exactly the cookies it
 * added (name + domain + path), and a cookie that another running run also added stays until that run is done too.
 */
export function sessionCookies(context: () => CookieContext | null) {
  const refs = new Map<string, number>();
  const key = (c: SessionCookie) => JSON.stringify([c.name, bare(c.domain), c.path]);
  return {
    async add(cookies: SessionCookie[]) {
      const ctx = context();
      if (!ctx) throw new Error("the headless browser is not running");
      await ctx.addCookies(cookies.map(toPlaywrightCookie));
      for (const c of cookies) refs.set(key(c), (refs.get(key(c)) ?? 0) + 1);
    },
    async remove(cookies: SessionCookie[]) {
      for (const c of cookies) {
        const n = (refs.get(key(c)) ?? 1) - 1;
        if (n > 0) {
          refs.set(key(c), n);
          continue;
        }
        refs.delete(key(c));
        // Chromium may store a host cookie with a leading dot: match both spellings, nothing else
        await context()?.clearCookies({ name: c.name, domain: new RegExp(`^\\.?${esc(bare(c.domain))}$`), path: c.path });
      }
    },
  };
}

/** Chromium's user agent says `HeadlessChrome/156…` in headless mode; sites key on that token (a 500 for robots.txt, a 403). Chromium's client hints already say "Chromium". */
export const withoutHeadless = (ua: string) => ua.replace(/Headless/g, "");

let chromeUA: Promise<string | undefined> | undefined;
/**
 * The user agent the headless browser sends, with Headless taken out: asked once per daemon of a throw-away Chromium (CDP
 * Browser.getVersion), so it carries the real version and platform. undefined (one line to stderr) when it cannot be read, or
 * needs no change: the browser then keeps its own.
 */
export function chromeUserAgent(): Promise<string | undefined> {
  return (chromeUA ??= (async () => {
    const b = await chromium.launch({ channel: "chromium", headless: true, chromiumSandbox: true });
    try {
      const { userAgent } = await (await b.newBrowserCDPSession()).send("Browser.getVersion");
      return userAgent.includes("Headless") ? withoutHeadless(userAgent) : undefined;
    } finally {
      await b.close().catch(() => {});
    }
  })().catch((e) => {
    console.error(`hasat: could not read Chromium's user agent (${(e instanceof Error ? e.message : String(e)).split("\n")[0]}); the headless browser keeps its own, which says Headless`);
    return undefined;
  }));
}

/**
 * Playwright options for the headless profile. The proxy (config.json headless.proxy) is read when the daemon starts, so
 * changing it needs `hasat stop`. Chromium sends loopback (the daemon's WebSocket) around the proxy. `userAgent` (see
 * chromeUserAgent) goes in as --user-agent: the one switch that reaches every request, the extension's service worker included.
 */
export function launchOptions(cfg: Config, userAgent?: string) {
  return {
    channel: "chromium", // full Chromium in new headless mode: the headless shell cannot load extensions
    headless: true,
    chromiumSandbox: true,
    args: [`--disable-extensions-except=${cfg.extensionDir}`, `--load-extension=${cfg.extensionDir}`, ...(userAgent ? [`--user-agent=${userAgent}`] : [])],
    ...(cfg.proxy ? { proxy: cfg.proxy } : {}),
  };
}

/** Chromium with the Hasat extension, paired via pair.html; closes itself after an idle period. */
export function createHeadless(cfg: Config, hub: Hub) {
  let ctx: BrowserContext | null = null;
  let starting: Promise<HubConn> | null = null;
  let idle: NodeJS.Timeout | undefined;
  const idleMs = Number(env("HEADLESS_IDLE_MS")) || 5 * 60_000;
  const cookies = sessionCookies(() => ctx);

  function arm() {
    clearTimeout(idle);
    idle = setTimeout(() => (hub.busy("headless") ? arm() : void close()), idleMs);
    idle.unref();
  }

  async function launch(): Promise<HubConn> {
    if (!existsSync(join(cfg.extensionDir, "manifest.json"))) throw new Error(`extension build not found at ${cfg.extensionDir} — run npm run build`);
    const c = await chromium.launchPersistentContext(join(cfg.home, "headless-profile"), launchOptions(cfg, await chromeUserAgent()));
    ctx = c;
    c.on("close", () => {
      if (ctx === c) ctx = null;
    });
    try {
      const page = await c.newPage();
      await page.goto(`chrome-extension://${EXTENSION_ID}/pair.html#token=${cfg.token}&port=${cfg.port}&instance=headless`);
      return await hub.waitFor("headless", 30_000);
    } catch (e) {
      if (ctx === c) ctx = null; // pairing failed: don't leave a Chromium behind
      await c.close().catch(() => {});
      throw e;
    }
  }

  async function close() {
    clearTimeout(idle);
    const c = ctx;
    ctx = null;
    await c?.close().catch(() => {});
  }

  return {
    async ensure(): Promise<HubConn> {
      const ready = hub.pick("headless");
      if (!ready) starting ??= (ctx ? hub.waitFor("headless", 30_000) : launch()).finally(() => (starting = null));
      const conn = ready ?? (await starting!);
      arm();
      return conn;
    },
    /** use_session: the user's cookies for one run, in memory only (see toPlaywrightCookie); remove drops that run's cookies. */
    session: cookies,
    close,
  };
}
