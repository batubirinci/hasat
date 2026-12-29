import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type LaunchOptions } from "playwright";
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

/** High-entropy Client Hints payload for CDP Emulation.setUserAgentOverride (preserves Sec-CH-UA-* and navigator.userAgentData). */
export type UserAgentMetadata = {
  brands: { brand: string; version: string }[];
  fullVersionList: { brand: string; version: string }[];
  fullVersion: string;
  platform: string;
  platformVersion: string;
  architecture: string;
  model: string;
  mobile: boolean;
  bitness: string;
  wow64: boolean;
};

/** Coherent UA + high-entropy Client Hints derived from the live Chromium instance's own Browser.getVersion. */
export type ClientHintsProfile = {
  rawUserAgent: string;
  userAgent: string;
  acceptLanguage: string;
  navigatorPlatform: string;
  userAgentMetadata: UserAgentMetadata;
};

/** Structured error thrown when Chromium cannot launch (missing binary, container/sandbox restriction). */
export class BrowserUnavailableError extends Error {
  readonly code = "browser_unavailable" as const;
  readonly _reason = "browser_unavailable" as const;
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "BrowserUnavailableError";
  }
}

/**
 * Derive a coherent UA + high-entropy Client Hints profile from Chromium's own Browser.getVersion string.
 * Removes `Headless` without passing `--user-agent` (which clears Chromium's high-entropy Client Hints).
 */
export function buildClientHintsProfile(rawUserAgent: string, lang = configuredLang()): ClientHintsProfile {
  const userAgent = withoutHeadless(rawUserAgent);
  const verMatch = /Chrome\/(\d+(?:\.\d+)*)/.exec(userAgent);
  const fullVersion = verMatch?.[1] ?? "136.0.0.0";
  const major = fullVersion.split(".")[0] || "136";
  const isMac = /Macintosh|Mac OS X/i.test(userAgent) || (!/Windows|Linux/i.test(userAgent) && process.platform === "darwin");
  const isWin = /Windows/i.test(userAgent) || (!isMac && !/Linux/i.test(userAgent) && process.platform === "win32");
  const platform = isMac ? "macOS" : isWin ? "Windows" : "Linux";
  const platformVersion = isMac ? "15.0.0" : isWin ? "10.0.0" : "6.5.0";
  const architecture = process.arch === "arm64" ? "arm" : "x86";
  const navigatorPlatform = isMac ? "MacIntel" : isWin ? "Win32" : process.arch === "arm64" ? "Linux aarch64" : "Linux x86_64";
  const bitness = "64";
  const brands = [
    { brand: "Chromium", version: major },
    { brand: "Google Chrome", version: major },
    { brand: "Not.A/Brand", version: "99" },
  ];
  const fullVersionList = [
    { brand: "Chromium", version: fullVersion },
    { brand: "Google Chrome", version: fullVersion },
    { brand: "Not.A/Brand", version: "99.0.0.0" },
  ];
  return {
    rawUserAgent,
    userAgent,
    acceptLanguage: acceptLanguages(lang),
    navigatorPlatform,
    userAgentMetadata: {
      brands,
      fullVersionList,
      fullVersion,
      platform,
      platformVersion,
      architecture,
      model: "",
      mobile: false,
      bitness,
      wow64: false,
    },
  };
}

export type CdpSender = { send(method: string, params?: Record<string, unknown>): Promise<unknown> };

/** Apply coherent UA + high-entropy Client Hints on a CDP page/target session via Emulation.setUserAgentOverride. */
export async function applyClientHints(cdp: CdpSender, profile: ClientHintsProfile): Promise<void> {
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent: profile.userAgent,
    acceptLanguage: profile.acceptLanguage,
    platform: profile.navigatorPlatform,
    userAgentMetadata: profile.userAgentMetadata,
  });
}

/** Query Browser.getVersion on an already-launched Chromium instance (no throwaway second launch). */
export async function readBrowserClientHints(
  browser: Pick<Browser, "newBrowserCDPSession">,
  lang = configuredLang(),
): Promise<ClientHintsProfile | undefined> {
  try {
    const cdp = await browser.newBrowserCDPSession();
    try {
      const { userAgent } = (await cdp.send("Browser.getVersion")) as { userAgent?: string };
      if (!userAgent) return undefined;
      return buildClientHintsProfile(userAgent, lang);
    } finally {
      await cdp.detach().catch(() => {});
    }
  } catch {
    return undefined;
  }
}

/** What chromeUserAgent needs of a browser (Playwright's Browser has it); a parameter so a test can stand in for Chromium. */
export type UaBrowser = { newBrowserCDPSession(): Promise<{ send(method: "Browser.getVersion"): Promise<{ userAgent: string }> }>; close(): Promise<void> };
const launchThrowAway = (): Promise<UaBrowser> => chromium.launch({ channel: "chromium", headless: true, chromiumSandbox: true });
const UA_READ_MS = 15_000;

async function readUserAgent(launch: () => Promise<UaBrowser>, ms: number): Promise<string | undefined> {
  let b: UaBrowser | undefined;
  let over = false;
  const read = (async () => {
    const opened = await launch();
    if (over) {
      await opened.close().catch(() => {}); // came up after the limit: nobody waits for it any more
      return undefined;
    }
    b = opened;
    const { userAgent } = await (await opened.newBrowserCDPSession()).send("Browser.getVersion");
    return userAgent.includes("Headless") ? withoutHeadless(userAgent) : undefined;
  })();
  read.catch(() => {}); // after the limit a late failure is nobody's
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error(`no answer in ${ms / 1000} s`)), ms)));
  try {
    const ua = await Promise.race([read, limit]);
    await b?.close().catch(() => {});
    return ua;
  } catch (e) {
    over = true;
    void b?.close().catch(() => {}); // a hung browser is closed in the background, never waited for
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

let chromeUA: Promise<string | undefined> | undefined;
/**
 * The user agent the headless browser sends, with Headless taken out: asked once per daemon of a throw-away Chromium (CDP
 * Browser.getVersion), so it carries the real version and platform. undefined when Chromium needs no change (remembered), or when
 * the read failed or took longer than 15 s (one line to stderr; not remembered, the next headless launch asks again): the browser
 * then keeps its own user agent.
 */
export function chromeUserAgent(launch: () => Promise<UaBrowser> = launchThrowAway, ms = UA_READ_MS): Promise<string | undefined> {
  if (chromeUA) return chromeUA;
  const p: Promise<string | undefined> = readUserAgent(launch, ms).catch((e) => {
    if (chromeUA === p) chromeUA = undefined;
    console.error(`hasat: could not read Chromium's user agent (${(e instanceof Error ? e.message : String(e)).split("\n")[0]}); the headless browser keeps its own, which says Headless`);
    return undefined;
  });
  return (chromeUA = p);
}

/**
 * The language of the headless browser: en-US, not the OS locale. HASAT_HEADLESS_LANG names another BCP-47 tag; an invalid one is
 * ignored with a line to the daemon log. launchOptions passes it as --lang (the UI language) and --accept-lang (see acceptLanguages:
 * the Accept-Language header of every request, service worker fetches included, and navigator.language / navigator.languages): on
 * macOS --lang alone leaves those on the OS locale. This sets what the browser asks for, not what a site answers (geo-IP, cookies
 * and a profile that remembers a choice can still win). The user's own Chrome is never touched.
 */
export function headlessLang(raw: string | undefined = env("HEADLESS_LANG"), warn: (msg: string) => void = console.error): string {
  if (raw === undefined) return "en-US";
  try {
    // a 2–3 letter language first: getCanonicalLocales alone also takes "english" (a registered 5–8 letter subtag)
    if (/^[A-Za-z]{2,3}(-|$)/.test(raw)) return Intl.getCanonicalLocales(raw)[0];
  } catch {
    // falls through to the warning
  }
  warn(`hasat: HASAT_HEADLESS_LANG "${raw}" is not a BCP-47 tag (de-DE, fr, zh-Hant-TW); the headless browser uses en-US`);
  return "en-US";
}

/** What --accept-lang carries: the tag, then its language subtag, as Chrome lists a user's languages (en-US → en-US,en; fr stays fr). */
export function acceptLanguages(tag: string): string {
  const language = tag.split("-")[0];
  return language === tag ? tag : `${tag},${language}`;
}

let configured: string | undefined;
/** The configured language, read once per process: the environment does not change under a daemon, and a bad value is warned about once. */
const configuredLang = () => (configured ??= headlessLang());

/**
 * Playwright options for the MV3 headless profile. The proxy (config.json headless.proxy) is read when the daemon starts, so
 * changing it needs `hasat stop`. Chromium sends loopback (the daemon's WebSocket) around the proxy.
 * Prefer CDP Emulation.setUserAgentOverride (see applyClientHints) over `--user-agent` so high-entropy Client Hints stay intact;
 * `userAgent` remains supported when explicitly passed.
 */
const configuredExecutablePath = (): string | undefined =>
  env("CHROMIUM_EXECUTABLE_PATH") || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined;

export function launchOptions(cfg: Config, userAgent?: string, lang = configuredLang()) {
  const executablePath = configuredExecutablePath();
  return {
    ...(executablePath ? { executablePath } : { channel: "chromium" }), // full Chromium in new headless mode: the headless shell cannot load extensions
    headless: true,
    chromiumSandbox: true,
    args: [`--disable-extensions-except=${cfg.extensionDir}`, `--load-extension=${cfg.extensionDir}`, `--lang=${lang}`, `--accept-lang=${acceptLanguages(lang)}`, ...(userAgent ? [`--user-agent=${userAgent}`] : [])],
    ...(cfg.proxy ? { proxy: cfg.proxy } : {}),
  };
}

/**
 * Lightweight single-launch Playwright options for the Direct Browser Fast-Path (no MV3 extension, no --user-agent).
 * Uses Playwright's headless shell by default (~3.5x faster cold start & lower RSS than full Chromium + extension);
 * high-entropy Client Hints are applied per page via CDP Emulation.setUserAgentOverride.
 */
export function directLaunchOptions(cfg: Pick<Config, "proxy">, lang = configuredLang()): LaunchOptions {
  const noSandbox = env("CHROMIUM_NO_SANDBOX") === "1";
  const executablePath = configuredExecutablePath();
  return {
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    chromiumSandbox: !noSandbox,
    args: [
      `--lang=${lang}`,
      `--accept-lang=${acceptLanguages(lang)}`,
      "--disable-background-networking",
      "--disable-background-timer-throttling",
      "--disable-breakpad",
      "--disable-component-update",
      "--disable-default-apps",
      "--disable-extensions",
      "--disable-sync",
      "--metrics-recording-only",
      "--no-first-run",
      "--disable-dev-shm-usage",
      ...(noSandbox ? ["--no-sandbox", "--disable-setuid-sandbox"] : []),
    ],
    ...(cfg.proxy ? { proxy: cfg.proxy } : {}),
  };
}

/** Ablation / fallback switch: true when MV3 extension headless mode is explicitly forced instead of direct Playwright. */
export const useMv3Headless = (): boolean => env("USE_MV3_HEADLESS") === "1" || env("DISABLE_DIRECT_BROWSER") === "1";

/** Shared warm direct Playwright browser handle (single process, per-run isolated BrowserContext created by callers). */
export type DirectBrowserHandle = {
  browser: Browser;
  clientHints: ClientHintsProfile | undefined;
  lang: string;
};

/** Classify Chromium launch errors (missing executable, container sandbox restrictions) into an honest BrowserUnavailableError. */
export function toBrowserUnavailableError(e: unknown): BrowserUnavailableError {
  if (e instanceof BrowserUnavailableError) return e;
  const raw = e instanceof Error ? e.message : String(e);
  const firstLine = raw.split("\n")[0].trim();
  const sandboxHint = /sandbox|namespace|SUID|EPERM|EACCES|Operation not permitted|seccomp/i.test(raw)
    ? " (container/sandbox restricts Chromium; set HASAT_CHROMIUM_NO_SANDBOX=1 if permitted or use non-browser HTTP/protocol modes)"
    : /Executable doesn't exist|Failed to launch|ENOENT/i.test(raw)
      ? " (Chromium binary missing; run `npx playwright install chromium` or use non-browser HTTP/protocol modes)"
      : "";
  return new BrowserUnavailableError(`browser_unavailable: headless Chromium could not launch (${firstLine})${sandboxHint}`, e);
}

/** Launch a single Chromium instance for the direct fast-path (falls back from headless-shell to channel: "chromium" only if binary is absent). */
export async function launchDirectBrowser(cfg: Pick<Config, "proxy">, lang = configuredLang()): Promise<DirectBrowserHandle> {
  const opts = directLaunchOptions(cfg, lang);
  let browser: Browser;
  try {
    browser = await chromium.launch(opts);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/Executable doesn't exist|ENOENT/i.test(msg)) {
      try {
        browser = await chromium.launch({ ...opts, channel: "chromium" });
      } catch (e2) {
        throw toBrowserUnavailableError(e2);
      }
    } else {
      throw toBrowserUnavailableError(e);
    }
  }
  const clientHints = await readBrowserClientHints(browser, lang);
  return { browser, clientHints, lang };
}

const BUILD_MARKER = "hasat-extension-build";

const read = (f: string) => {
  try {
    return readFileSync(f, "utf8");
  } catch {
    return null;
  }
};
/** A Chromium holds the profile: its SingletonLock is there (a symlink to host-pid that points nowhere, so lstat, not exists). */
const held = (profileDir: string) => {
  try {
    lstatSync(join(profileDir, "SingletonLock"));
    return true;
  } catch {
    return false;
  }
};

/**
 * Chromium keeps serving an extension's cached service worker from the profile after a rebuild: drop it when the build's fingerprint
 * differs from the marker (or there is no readable marker). Returns the fingerprint for launch to write once the browser is up — or null
 * while another Chromium holds the profile: nothing is wiped under it and no marker is written, so the next launch tries again.
 */
export function refreshStaleWorker(profileDir: string, extensionDir: string): string | null {
  const hash = createHash("sha256");
  for (const f of ["manifest.json", "sw.js", "content.js"]) if (existsSync(join(extensionDir, f))) hash.update(readFileSync(join(extensionDir, f)));
  const fingerprint = hash.digest("hex");
  if (read(join(profileDir, BUILD_MARKER)) === fingerprint) return fingerprint;
  if (held(profileDir)) return null;
  rmSync(join(profileDir, "Default", "Service Worker"), { recursive: true, force: true });
  return fingerprint;
}

/**
 * Headless Chromium manager:
 * - Direct fast-path (`ensureDirect` / `acquireDirectLease`): single warm Playwright `Browser` with coherent CDP Client Hints;
 *   each run creates its own isolated `BrowserContext` (zero cookie/storage sharing).
 * - MV3 extension bridge (`ensure`): single-launch persistent Chromium with the Hasat extension paired via `pair.html`
 *   (no throwaway second Chromium launch; CDP Client Hints applied to pages once up).
 * Both close cleanly after an idle period or on `close()`.
 */
export function createHeadless(cfg: Config, hub: Hub) {
  let ctx: BrowserContext | null = null;
  let starting: Promise<HubConn> | null = null;
  let direct: DirectBrowserHandle | null = null;
  let directStarting: Promise<DirectBrowserHandle> | null = null;
  let directActive = 0;
  let idle: NodeJS.Timeout | undefined;
  let closing: Promise<void> = Promise.resolve(); // the browser close() let go of, until it has left the profile
  const idleMs = Number(env("HEADLESS_IDLE_MS")) || 5 * 60_000;
  const cookies = sessionCookies(() => ctx);

  function arm() {
    clearTimeout(idle);
    idle = setTimeout(() => (hub.busy("headless") || directActive > 0 ? arm() : void close()), idleMs);
    idle.unref();
  }

  async function applyMv3ClientHints(c: BrowserContext, initialPage: Awaited<ReturnType<BrowserContext["newPage"]>>) {
    if (typeof c.newCDPSession !== "function") return;
    try {
      const cdp = await c.newCDPSession(initialPage);
      const { userAgent } = (await cdp.send("Browser.getVersion")) as { userAgent?: string };
      if (!userAgent || !userAgent.includes("Headless")) {
        await cdp.detach().catch(() => {});
        return;
      }
      const profile = buildClientHintsProfile(userAgent, configuredLang());
      // Keep CDP session attached for page lifetime: detaching reverts Emulation.setUserAgentOverride in Chromium.
      await applyClientHints(cdp, profile).catch(() => {});
      initialPage.on("close", () => void cdp.detach().catch(() => {}));
      c.on("page", (p) => {
        void c
          .newCDPSession(p)
          .then(async (session) => {
            await applyClientHints(session, profile).catch(() => {});
            p.on("close", () => void session.detach().catch(() => {}));
          })
          .catch(() => {});
      });
    } catch {
      // non-fatal: extension pairing and scraping still work if CDP override is unavailable
    }
  }

  async function launch(): Promise<HubConn> {
    if (!existsSync(join(cfg.extensionDir, "manifest.json"))) throw new Error(`extension build not found at ${cfg.extensionDir} — run npm run build`);
    const profile = join(cfg.home, "headless-profile");
    await closing; // the old browser has left the profile before this one looks at it
    const build = refreshStaleWorker(profile, cfg.extensionDir);
    // Single launch: no throwaway chromeUserAgent() Chromium; coherent Client Hints applied via CDP once up.
    const c = await chromium.launchPersistentContext(profile, launchOptions(cfg));
    ctx = c;
    c.on("close", () => {
      if (ctx === c) ctx = null;
    });
    try {
      if (build) {
        try {
          writeFileSync(join(profile, BUILD_MARKER), build);
        } catch {
          // not fatal: a missing marker only costs one more wipe of the worker cache at the next launch
        }
      }
      const page = await c.newPage();
      await applyMv3ClientHints(c, page);
      await page.goto(`chrome-extension://${EXTENSION_ID}/pair.html#token=${cfg.token}&port=${cfg.port}&instance=headless`);
      return await hub.waitFor("headless", 30_000);
    } catch (e) {
      if (ctx === c) ctx = null; // pairing failed: don't leave a Chromium behind
      await c.close().catch(() => {});
      throw e;
    }
  }

  async function launchDirect(): Promise<DirectBrowserHandle> {
    await closing;
    const handle = await launchDirectBrowser(cfg, configuredLang());
    direct = handle;
    handle.browser.on("disconnected", () => {
      if (direct === handle) direct = null;
    });
    return handle;
  }

  async function ensureDirect(): Promise<DirectBrowserHandle> {
    if (direct && direct.browser.isConnected()) {
      arm();
      return direct;
    }
    direct = null;
    directStarting ??= launchDirect().finally(() => (directStarting = null));
    const handle = await directStarting;
    arm();
    return handle;
  }

  async function acquireDirectLease(): Promise<{ handle: DirectBrowserHandle; release(): void }> {
    directActive++;
    try {
      const handle = await ensureDirect();
      let released = false;
      return {
        handle,
        release() {
          if (released) return;
          released = true;
          directActive = Math.max(0, directActive - 1);
          arm();
        },
      };
    } catch (e) {
      directActive = Math.max(0, directActive - 1);
      throw e;
    }
  }

  async function close() {
    clearTimeout(idle);
    const c = ctx;
    const d = direct;
    ctx = null;
    direct = null;
    closing = closing.then(async () => {
      await Promise.all([c?.close().catch(() => {}), d?.browser.close().catch(() => {})]);
    });
    await closing;
  }

  return {
    async ensure(): Promise<HubConn> {
      const ready = hub.pick("headless");
      if (!ready) starting ??= (ctx ? hub.waitFor("headless", 30_000) : launch()).finally(() => (starting = null));
      const conn = ready ?? (await starting!);
      arm();
      return conn;
    },
    ensureDirect,
    acquireDirectLease,
    /** use_session: the user's cookies for one run, in memory only (see toPlaywrightCookie); remove drops that run's cookies. */
    session: cookies,
    close,
  };
}
export type HeadlessController = ReturnType<typeof createHeadless>;
