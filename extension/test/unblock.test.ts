import { describe, expect, it } from "vitest";
import { DEFAULT_UNBLOCKER } from "@scraper61/shared";
import { norm } from "../src/core/dom";
import { detectCaptcha, detectOverlay, unblockPage } from "../src/core/unblock";

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");
const visible = () => true; // jsdom has no layout
const fast = { ...DEFAULT_UNBLOCKER, minDelayBetweenAttempts: 0 };
const long = `<main>${"<p>Real page content with many words in it.</p>".repeat(60)}</main>`;

describe("detectCaptcha", () => {
  it("a challenge page: the widget with its sitekey", () => {
    expect(detectCaptcha(parse(`<body><p>Please verify</p><div class="g-recaptcha" data-sitekey="6Lc-key"></div></body>`), visible)).toEqual({ category: "recaptcha_v2", sitekey: "6Lc-key" });
    expect(detectCaptcha(parse(`<body><iframe src="https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=checkbox&sitekey=hc-key"></iframe></body>`), visible)).toEqual({ category: "hcaptcha", sitekey: "hc-key" });
    expect(detectCaptcha(parse(`<head><title>Just a moment...</title></head><body></body>`), visible)).toEqual({ category: "cloudflare_turnstile" });
    expect(detectCaptcha(parse(`<body><iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=x"></iframe></body>`), visible)).toEqual({ category: "datadome" });
    expect(detectCaptcha(parse(`<body><h1>Are you a robot?</h1><img src="/captcha.png"><input name="code"></body>`), visible)).toEqual({ category: "custom_captcha" });
    expect(detectCaptcha(parse(`<body><p>Type the code</p><img src="/captcha.php"><input name="code"></body>`), visible)).toEqual({ category: "custom_captcha" });
  });

  it("not a blocker: a widget in a form of a normal page, or reCAPTCHA v3's script on it", () => {
    expect(detectCaptcha(parse(`<body>${long}<form><div class="g-recaptcha" data-sitekey="k"></div></form></body>`), visible)).toBeNull();
    expect(detectCaptcha(parse(`<head><script src="https://www.google.com/recaptcha/api.js?render=k3"></script></head><body>${long}</body>`), visible)).toBeNull();
  });

  it("a widget in an overlay over a normal page is a blocker; a hidden one is not", () => {
    expect(detectCaptcha(parse(`<body>${long}<div role="dialog"><div class="h-captcha" data-sitekey="hk"></div></div></body>`), visible)).toEqual({ category: "hcaptcha", sitekey: "hk" });
    expect(detectCaptcha(parse(`<body>${long}<div role="dialog"><div class="h-captcha" data-sitekey="hk"></div></div></body>`), () => false)).toBeNull();
  });

  it("invisible captchas never block: the v3 / invisible v2 badge, data-size=invisible, a footer notice", async () => {
    const badge = `<div class="grecaptcha-badge" style="position:fixed;bottom:14px;right:-186px"><div class="grecaptcha-logo"><iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=6LcV3KEY&co=x&size=invisible&cb=z"></iframe></div></div>`;
    for (const h of [
      `<body>${long}${badge}</body>`,
      `<body><h1>Sign in</h1>${badge}</body>`,
      `<head><script src="https://www.google.com/recaptcha/api.js?render=k3"></script></head><body><h1>Login</h1></body>`,
      `<body><form><button class="g-recaptcha" data-sitekey="6LcINV" data-callback="onSubmit" data-size="invisible">Post comment</button></form></body>`,
      `<body>${long}<form><button class="g-recaptcha" data-sitekey="6LcINV" data-callback="onSubmit" data-size="invisible">Post comment</button></form>${badge}</body>`,
      `<body><h1>Contact</h1><form><input name=email><button>Send</button></form><p>This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.</p></body>`,
    ]) {
      expect(detectCaptcha(parse(h), visible)).toBeNull();
      expect(await unblockPage(parse(h), fast, visible)).toEqual({});
    }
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

  it("never clicks a control that buys, orders, deletes or navigates away", async () => {
    for (const [h, cat] of [
      [`<div role="dialog">You must be 18+ to buy alcohol. <button>Confirm order</button><button>Cancel</button></div>`, "age"],
      [`<div role="dialog">Are you over 18? <button>Yes, buy now</button><input type="submit" value="Confirm: delete account"><a href="/shop">Yes, enter the shop</a></div>`, "age"],
      [`<div id="onetrust-banner-sdk">We use cookies. <a href="https://example.test/cookie-policy">Learn about strictly necessary cookies</a> <button>Accept all</button><button>Reject and subscribe</button></div>`, "consent"],
    ]) {
      const doc = parse(`<body>${long}${h}</body>`);
      const clicked: string[] = [];
      doc.addEventListener("click", (e) => (clicked.push((e.target as Element).outerHTML), e.preventDefault()), true);
      expect(await unblockPage(doc, fast, visible)).toEqual({});
      expect(clicked, cat).toEqual([]);
      expect(doc.querySelector('[role="dialog"], #onetrust-banner-sdk')).toBeNull(); // handle: removed instead
    }
  });

  it("consent: anchored reject phrases first, visible controls only, never the close (×) control", async () => {
    const run = async (inner: string, vis: (e: Element) => boolean = visible) => {
      const doc = parse(`<body>${long}<div id="onetrust-banner-sdk">We use cookies. ${inner}</div></body>`);
      const clicked: string[] = [];
      doc.addEventListener("click", (e) => clicked.push(norm((e.target as Element).textContent) || (e.target as Element).getAttribute("aria-label")!), true);
      await unblockPage(doc, fast, vis);
      return { clicked, gone: !doc.getElementById("onetrust-banner-sdk") };
    };
    expect(await run(`<a href="/policy">Learn about strictly necessary cookies</a><button>Necessary (5)</button><button>Accept all</button><button>Deny</button>`)).toEqual({ clicked: ["Deny"], gone: true });
    expect(await run(`<button hidden>Reject all</button><button>Accept all</button>`, (e) => !(e as HTMLElement).hidden)).toEqual({ clicked: [], gone: true });
    expect(await run(`<button>Accept all</button><button aria-label="Close">×</button>`)).toEqual({ clicked: [], gone: true });
    expect(await run(`<button>Accept</button><a href="#">Continue without accepting</a>`)).toEqual({ clicked: ["Continue without accepting"], gone: true });
    expect(await run(`<button>Agree</button><button>I disagree</button>`)).toEqual({ clicked: ["I disagree"], gone: true });
  });

  it("error categories block; captchas go to the service worker", async () => {
    expect(await unblockPage(parse(`<body>${long}<div role="dialog">Choose your country</div></body>`), { ...fast, country_chooser: "error" }, visible)).toEqual({ blocked: "country_chooser" });
    expect(await unblockPage(parse(`<body><div class="g-recaptcha" data-sitekey="k"></div></body>`), fast, visible)).toEqual({ captcha: { category: "recaptcha_v2", sitekey: "k" } });
  });
});
