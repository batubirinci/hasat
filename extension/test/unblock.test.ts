import { describe, expect, it } from "vitest";
import { DEFAULT_UNBLOCKER } from "@scraper61/shared";
import { detectCaptcha, detectOverlay, unblockPage } from "../src/core/unblock";

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");
const visible = () => true; // jsdom has no layout
const fast = { ...DEFAULT_UNBLOCKER, minDelayBetweenAttempts: 0 };
const long = `<main>${"<p>Real page content with many words in it.</p>".repeat(60)}</main>`;

describe("detectCaptcha", () => {
  it("a challenge page: the widget with its sitekey", () => {
    expect(detectCaptcha(parse(`<body><p>Please verify</p><div class="g-recaptcha" data-sitekey="6Lc-key" data-size="invisible"></div></body>`))).toEqual({ category: "recaptcha_v2", sitekey: "6Lc-key", invisible: true });
    expect(detectCaptcha(parse(`<body><iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=checkbox&sitekey=hc-key"></iframe></body>`))).toEqual({ category: "hcaptcha", sitekey: "hc-key" });
    expect(detectCaptcha(parse(`<head><title>Just a moment...</title></head><body></body>`))).toEqual({ category: "cloudflare_turnstile" });
    expect(detectCaptcha(parse(`<body><iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=x"></iframe></body>`))).toEqual({ category: "datadome" });
    expect(detectCaptcha(parse(`<body><h1>Are you a robot?</h1><img src="/captcha.png"><input name="code"></body>`))).toEqual({ category: "custom_captcha" });
  });

  it("not a blocker: a widget in a form of a normal page, or reCAPTCHA v3's script on it", () => {
    expect(detectCaptcha(parse(`<body>${long}<form><div class="g-recaptcha" data-sitekey="k"></div></form></body>`))).toBeNull();
    expect(detectCaptcha(parse(`<head><script src="https://www.google.com/recaptcha/api.js?render=k3"></script></head><body>${long}</body>`))).toBeNull();
  });

  it("a widget in an overlay over a normal page is a blocker", () => {
    expect(detectCaptcha(parse(`<body>${long}<div role="dialog"><div class="h-captcha" data-sitekey="hk"></div></div></body>`))).toEqual({ category: "hcaptcha", sitekey: "hk" });
  });
});

describe("detectOverlay / unblockPage", () => {
  it("categorises overlays by their text; a long dialog is content", () => {
    const doc = parse(`<body>${long}<div role="dialog">Subscribe to our newsletter <button>×</button></div></body>`);
    expect(detectOverlay(doc, new Set(), visible)?.category).toBe("newsletter_popup");
    expect(detectOverlay(parse(`<body><div role="dialog">${"text ".repeat(800)}</div></body>`), new Set(), visible)).toBeNull();
  });

  it("consent: clicks reject; age gate: confirms — the page's own handlers remove them", async () => {
    const doc = parse(`<body>${long}
      <div id="onetrust-banner-sdk">We use cookies. <button id="acc">Accept all</button><button id="rej">Reject all</button></div>
      <div role="dialog">Are you over 18? <button id="yes">Yes, I am 18+</button><a href="/leave">No</a></div></body>`);
    const clicked: string[] = [];
    for (const id of ["acc", "rej", "yes"])
      doc.getElementById(id)!.addEventListener("click", (e) => {
        clicked.push(id);
        (e.target as Element).parentElement!.remove();
      });
    expect(await unblockPage(doc, fast, visible)).toEqual({});
    expect(clicked).toEqual(["rej", "yes"]);
  });

  it("handle without a control removes the overlay and the scroll lock; warn only uses a close control", async () => {
    const doc = parse(`<body style="overflow:hidden">${long}<div class="cc-window">This site uses cookies.</div><div role="dialog">Join our mailing list<button aria-label="Close">x</button></div></body>`);
    let closed = 0;
    doc.querySelector('[aria-label="Close"]')!.addEventListener("click", () => closed++);
    expect(await unblockPage(doc, fast, visible)).toEqual({});
    expect(doc.querySelector(".cc-window")).toBeNull();
    expect(doc.body.style.overflow).toBe("visible");
    expect(closed).toBe(1);
    expect(doc.querySelector('[role="dialog"]')).not.toBeNull(); // warn: still there when the page ignores the click
  });

  it("error categories block; captchas go to the service worker", async () => {
    expect(await unblockPage(parse(`<body>${long}<div role="dialog">Choose your country</div></body>`), { ...fast, country_chooser: "error" }, visible)).toEqual({ blocked: "country_chooser" });
    expect(await unblockPage(parse(`<body><div class="g-recaptcha" data-sitekey="k"></div></body>`), fast, visible)).toEqual({ captcha: { category: "recaptcha_v2", sitekey: "k" } });
  });
});
