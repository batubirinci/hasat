import { describe, expect, it } from "vitest";
import { BLOCKER_CATEGORIES, DEFAULT_UNBLOCKER } from "@hasat/shared";
import { norm } from "../src/core/dom";
import { detectCaptcha, detectOverlay, seen, signInWall, unblockPage, wafPage } from "../src/core/unblock";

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

describe("AWS WAF's own pages: its challenge (passes by itself) and its CAPTCHA (needs a person)", () => {
  // dribbble.com's first visit (repro.md, football.html): HTTP 202, an empty title, gokuProps, token.awswaf.com's challenge.js, #challenge-container
  const waf =
    `<head><title></title><script>window.awsWafCookieDomainList = ['dribbble.com']; window.gokuProps = {"key":"AQID","iv":"CgAF","context":"0XC5"};</script>` +
    `<script src="https://043df3d55a9e.947e1d2c.us-east-1.token.awswaf.com/043df3d55a9e/c9933a44d03a/a6adabef7897/challenge.js"></script></head>` +
    `<body><div id="challenge-container"></div><script>AwsWafIntegration.saveReferrer(); AwsWafIntegration.checkForceRefresh().then(() => AwsWafIntegration.getToken().then(() => window.location.reload(true)));</script>` +
    `<noscript><h1>JavaScript is disabled</h1>In order to continue, we need to verify that you're not a robot. This requires JavaScript.</noscript></body>`;
  const captcha =
    `<head><title></title><script>window.gokuProps = {"key":"AQID","iv":"CgAF","context":"0XC5"};</script>` +
    `<script src="https://043df3d55a9e.947e1d2c.us-east-1.captcha.awswaf.com/043df3d55a9e/c9933a44d03a/a6adabef7897/captcha.js"></script></head>` +
    `<body><div id="captcha-container"></div><script>window.addEventListener("load", () => CaptchaScript.renderCaptcha(document.getElementById("captcha-container"), {}));</script></body>`;
  const list = (n: number) => `<ul class="items">${"<li><a href='/p/1'>Item with a short name</a></li>".repeat(n)}</ul>`;

  it("the challenge: AWS WAF's script with what only its page has (the 202, gokuProps / awsWafCookieDomainList, #challenge-container)", () => {
    expect(detectCaptcha(parse(waf), visible, 202)).toEqual({ category: "waf_challenge" });
    expect(detectCaptcha(parse(waf), visible)).toEqual({ category: "waf_challenge" }); // no status known: its markers are enough
    expect(detectCaptcha(parse(`<body><script src="https://x.token.awswaf.com/a/b/c/challenge.js"></script><script>AwsWafIntegration.getToken().then(() => location.reload())</script></body>`), visible, 202)).toEqual({ category: "waf_challenge" });
    expect(wafPage(parse(waf))).toBe("challenge");
  });

  it("not a challenge: healthy short pages that load AWS WAF's SDK or a script of their own named challenge.js", () => {
    const sdk = `<script src="https://0b1c2d3e4f5a.edge.sdk.awswaf.com/0b1c2d3e4f5a/a1b2c3d4e5f6/challenge.js" defer></script>`;
    for (const [name, html] of [
      ["the SDK on a small list page (1369 characters, like a laptops shop)", `<head>${sdk}</head><body>${list(20)}</body>`],
      ["AwsWafIntegration.fetch on a login page", `<body><form><input name="u"><input type="password"></form><script>AwsWafIntegration.fetch("/api/login", { method: "POST" })</script></body>`],
      ["a site's own /static/js/challenge.js", `<body><h1>Daily challenge</h1>${list(5)}<script src="/static/js/challenge.js"></script></body>`],
      ["an SPA shell of 22 characters with the SDK", `<head>${sdk}</head><body><div id="root">Loading old reddit…</div></body>`],
    ] as const) {
      expect(detectCaptcha(parse(html), visible, 200), name).toBeNull();
      expect(detectCaptcha(parse(html), visible), name).toBeNull();
      expect(wafPage(parse(html), 200), name).toBeNull();
    }
  });

  it("the CAPTCHA page needs a person: custom_captcha from AWS WAF, never waited for", () => {
    expect(detectCaptcha(parse(captcha), visible, 405)).toEqual({ category: "custom_captcha", vendor: "aws_waf" });
    expect(detectCaptcha(parse(captcha), visible)).toEqual({ category: "custom_captcha", vendor: "aws_waf" });
    expect(wafPage(parse(captcha), 405)).toBe("captcha");
  });

  it("is a category of its own, handled (waited for) by default", () => {
    expect(BLOCKER_CATEGORIES).toContain("waf_challenge");
    expect(DEFAULT_UNBLOCKER.waf_challenge).toBe("handle");
  });
});

describe("signInWall: where a signed-out visitor's list ends", () => {
  const grid = `<ol class="grid">${"<li><a href='/s/1'>Shot</a></li>".repeat(5)}</ol>`;

  it("a block that says so (Dribbble's: Sign up to continue), its phrase split over a link too", () => {
    expect(signInWall(parse(`<body>${grid}<div class="infinite-login-actions"><a class="form-btn" href="/signups/new">Sign up to continue</a></div></body>`), visible)).toBe(true);
    expect(signInWall(parse(`<body>${grid}<div><a href="/login">Log in</a> to continue</div></body>`), visible)).toBe(true);
    for (const t of ["Sign in to see more", "Create a free account to continue", "Join to continue", "Join Pinterest to keep browsing", "Log in to see more posts", "Login to continue", "Signup to see more", "Signin to continue", "Please sign in to continue", "Log in or sign up to see more", "Sign up or log in to continue"])
      expect(signInWall(parse(`<body>${grid}<section><h2>${t}</h2></section></body>`), visible), t).toBe(true);
  });

  it("a dialog with a password field, or a link / button whose text is sign in / log in / sign up", () => {
    expect(signInWall(parse(`<body>${grid}<div role="dialog"><h2>Welcome back</h2><input type="email"><input type="password"></div></body>`), visible)).toBe(true);
    expect(signInWall(parse(`<body>${grid}<div role="dialog"><p>See everything on our site</p><a href="/users/sign_in">Log in</a></div></body>`), visible)).toBe(true);
    expect(signInWall(parse(`<body>${grid}<dialog open><p>Members see more</p><button>Sign up</button></dialog></body>`), visible)).toBe(true);
  });

  it("not: a dialog whose sign-in link has other words (a cart drawer, a newsletter, a cookie notice), hidden or inert ones", () => {
    expect(signInWall(parse(`<body>${grid}<div role="dialog" class="cart-drawer"><p>Your cart is empty</p><a href="/account/login">Have an account? Check out faster</a></div></body>`), visible)).toBe(false);
    expect(signInWall(parse(`<body>${grid}<div role="dialog"><p>Get our weekly news</p><a href="/newsletter/signup">Subscribe</a></div></body>`), visible)).toBe(false);
    expect(signInWall(parse(`<body>${grid}<div role="dialog"><p>We use cookies</p><a href="/legal/registered-trademarks">Trademarks</a><button>OK</button></div></body>`), visible)).toBe(false);
    // Stack Exchange's closed sign-up modal, a closed mobile menu: in the page, hidden from people
    expect(signInWall(parse(`<body>${grid}<aside class="s-modal" role="dialog" aria-hidden="true"><a href="/users/login">Log in</a><input type="password"></aside></body>`), visible)).toBe(false);
    expect(signInWall(parse(`<body>${grid}<nav inert><div role="dialog"><a href="/login">Log in</a></div></nav></body>`), visible)).toBe(false);
    expect(signInWall(parse(`<body>${grid}<div aria-hidden="true"><p>Sign up to continue</p></div></body>`), visible)).toBe(false);
  });

  it("not: a site header's Log in link, a newsletter's Sign up for, a sign-in link in the page, a hidden wall", () => {
    expect(signInWall(parse(`<body><header><a href="/login">Log in</a><a href="/signup">Sign up</a></header>${grid}</body>`), visible)).toBe(false);
    expect(signInWall(parse(`<body>${grid}<footer><p>Sign up for our newsletter to continue receiving news</p></footer></body>`), visible)).toBe(false);
    expect(signInWall(parse(`<body>${grid}<p>Already a member? <a href="/login">Log in</a></p></body>`), visible)).toBe(false);
    expect(signInWall(parse(`<body>${grid}<div><a href="/login">Sign up to continue</a></div></body>`), () => false)).toBe(false);
    // fixed boxes need computed styles: the live document (a DOMParser one has no window in jsdom)
    document.body.innerHTML = `<div class="topbar" style="position:fixed;top:0"><a href="/">Home</a><a href="/login">Log in</a></div>${grid}`;
    expect(signInWall(document, visible)).toBe(false);
    document.body.innerHTML = `${grid}<div style="position:fixed;top:20%"><h2>Welcome back</h2><input type="password"></div>`;
    expect(signInWall(document, visible)).toBe(true); // a fixed box with a password field is one
  });

  it("seen by a person: visibility hidden and opacity 0 count as hidden (checkVisibility's options, old and new names)", () => {
    let asked: unknown;
    const el = (shown: boolean) => ({ checkVisibility: (o: unknown) => ((asked = o), shown), getClientRects: () => [{ width: 10, height: 10 }] }) as unknown as Element;
    expect(seen(el(true))).toBe(true);
    expect(asked).toEqual({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true });
    expect(seen(el(false))).toBe(false);
  });
});
