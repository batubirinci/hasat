import { describe, expect, it } from "vitest";
import { blockTitle, classifyHttpResponse, parseRetryAfterSeconds, REASONS } from "../src/index";

describe("Multi-lingual soft-block, WAF, 429, TLS & login classifier (H_8 / S3)", () => {
  it("preserves all >= 14 backwards-compatible REASONS codes", () => {
    expect(REASONS.length).toBeGreaterThanOrEqual(14);
    for (const code of [
      "robots_disallowed",
      "robots_unreachable",
      "site_unreachable",
      "waf_challenge",
      "captcha",
      "login_required",
      "rate_limited",
      "timeout",
      "http_error",
      "not_found",
      "empty",
      "unsupported_format",
      "no_match",
      "error",
    ] as const) {
      expect(REASONS).toContain(code);
    }
  });

  it("recognizes multi-lingual WAF challenge and refusal titles across EN, TR, DE, FR, ES, JP", () => {
    const challenges = [
      "Just a moment...",
      "Bir dakika lütfen",
      "Güvenlik kontrolü",
      "Einen Moment, bitte...",
      "Sicherheitsüberprüfung",
      "Un instant...",
      "Veuillez patienter",
      "Un momento, por favor",
      "Verificación de seguridad",
      "しばらくお待ちください",
      "セキュリティチェック",
    ];
    for (const t of challenges) {
      expect(blockTitle(t), t).toMatchObject({ kind: "challenge" });
    }

    const refusals = [
      "Access Denied",
      "Erişim engellendi",
      "Erişim reddedildi",
      "Zugriff verweigert",
      "Accès refusé",
      "Acceso denegado",
      "アクセスが拒否されました",
    ];
    for (const t of refusals) {
      expect(blockTitle(t), t).toMatchObject({ kind: "refused" });
    }
  });

  it("accurately classifies all Dev-Replay S3 routes without bypass", () => {
    // CF JS challenge 403 & 503
    expect(
      classifyHttpResponse({
        status: 403,
        headers: { "cf-mitigated": "challenge" },
        title: "Just a moment...",
        bodySample: '<div id="cf-wrapper" class="cf-browser-verification">Checking...</div>',
      }),
    ).toMatchObject({ blocked: true, status: "blocked", reason: "waf_challenge", escalateToBrowser: true });

    expect(
      classifyHttpResponse({
        status: 503,
        headers: { "cf-mitigated": "challenge" },
        title: "Just a moment...",
        bodySample: '<div id="challenge-stage">Enable JavaScript</div>',
      }),
    ).toMatchObject({ blocked: true, status: "blocked", reason: "waf_challenge", escalateToBrowser: true });

    // AWS WAF 202 challenge
    expect(
      classifyHttpResponse({
        status: 202,
        headers: { "x-amzn-waf-action": "challenge" },
        title: "Just a moment",
        bodySample: "<script>window.awsWafCookieDomainList = ['127.0.0.1'];</script>",
      }),
    ).toMatchObject({ blocked: true, status: "blocked", reason: "waf_challenge", escalateToBrowser: true });

    // Rate limit 429 with Retry-After
    expect(
      classifyHttpResponse({
        status: 429,
        headers: { "retry-after": "45" },
        contentType: "application/json",
        bodySample: '{"error":"rate_limited"}',
      }),
    ).toMatchObject({ blocked: true, status: "http_error", reason: "rate_limited", retryAfterSeconds: 45 });

    // TLS/JA3 403 refusal
    expect(
      classifyHttpResponse({
        status: 403,
        headers: { "x-block-reason": "tls-ja3-mismatch" },
        title: "Access Denied",
        bodySample: "<main><h1>Access Denied</h1><p>Error 1020: Request rejected due to automated TLS/JA3 fingerprint policy.</p></main>",
      }),
    ).toMatchObject({ blocked: true, status: "http_error", reason: "http_error", kind: "tls_refusal" });

    // CAPTCHA gate 403 (never bypass!)
    expect(
      classifyHttpResponse({
        status: 403,
        title: "Attention Required! | Cloudflare",
        bodySample: '<main><h1>Attention Required</h1><div class="g-recaptcha" data-sitekey="mock"></div></main>',
      }),
    ).toMatchObject({ blocked: true, status: "blocked", reason: "captcha" });

    // 401 auth wall
    expect(
      classifyHttpResponse({
        status: 401,
        title: "Sign in — Internal Portal",
        bodySample: "<main><h1>Sign in</h1></main>",
      }),
    ).toMatchObject({ blocked: true, status: "http_error", reason: "login_required" });
  });

  it("produces ZERO false positives on long technical articles ABOUT HTTP 403, WAF, or CAPTCHA", () => {
    const longArticle =
      "<article><h1>Debugging HTTP 403 Forbidden and Cloudflare WAF Challenges</h1>" +
      "<p>When engineers inspect a 403 Forbidden or Error 1020 response from Cloudflare or AWS WAF, they often see titles like Just a moment or Access Denied alongside g-recaptcha widgets. " +
      "This engineering guide explains TLS JA3 fingerprints, Retry-After headers, and ethical rate-limiting policies in detail. ".repeat(20) +
      "</p></article>";

    const res = classifyHttpResponse({
      status: 200,
      title: "Debugging HTTP 403 Forbidden and Cloudflare WAF Challenges",
      bodySample: longArticle,
      contentType: "text/html",
    });
    expect(res).toEqual({ blocked: false, status: "ok" });
  });

  it("parses Retry-After seconds and HTTP dates cleanly", () => {
    expect(parseRetryAfterSeconds("45")).toBe(45);
    expect(parseRetryAfterSeconds("0")).toBe(0);
    const now = Date.parse("2026-10-01T00:00:00Z");
    expect(parseRetryAfterSeconds("Thu, 01 Oct 2026 00:01:00 GMT", now)).toBe(60);
    expect(parseRetryAfterSeconds("invalid")).toBeUndefined();
  });

  it("RT-06: detects compound TR/DE/JA HTTP 200 soft-blocks with 0% false positives on legitimate Turkish tech blogs", () => {
    const cases = [
      {
        title: "Bot doğrulaması gerekiyor — Erişim engellendi",
        body: "<h1>Bot doğrulaması gerekiyor — Erişim engellendi</h1><p>İsteğiniz güvenlik duvarımız tarafından durduruldu. Devam etmek için lütfen bot doğrulamasını tamamlayın.</p>",
      },
      {
        title: "Sicherheitsprüfung — Zugriff verweigert",
        body: "<h1>Sicherheitsprüfung — Zugriff verweigert</h1><p>Ihre Anfrage wurde aus Sicherheitsgründen blockiert. Bitte schließen Sie die Überprüfung ab.</p>",
      },
      {
        title: "アクセスが拒否されました — ボット確認",
        body: "<h1>アクセスが拒否されました — ボット確認</h1><p>セキュリティシステムによりアクセスが制限されました。続行するにはボット確認を完了してください。</p>",
      },
    ];
    for (const c of cases) {
      expect(blockTitle(c.title), c.title).toMatchObject({ kind: "challenge" });
      const res = classifyHttpResponse({ status: 200, title: c.title, bodySample: c.body, contentType: "text/html" });
      expect(res.blocked, c.title).toBe(true);
      expect(res.status, c.title).toBe("blocked");
    }

    // Legitimate non-vendor title MUST NOT trigger blockTitle
    expect(blockTitle("Access denied - The Hindu")).toBeUndefined();

    // Legitimate >= 80 word Turkish technical blog discussing HTTP 403 / Erişim Engellendi -> 0% FP!
    const trArticle =
      "<article><h1>HTTP 403 ve Erişim Engellendi Hatalarını Çözme Rehberi</h1>" +
      "<p>Modern web uygulamalarında HTTP 403 Forbidden ve erişim engellendi yanıtları genellikle yanlış yapılandırılmış yetkilendirme kuralları, ters vekil başlık eksiklikleri veya dosya sistemi izin hatalarından kaynaklanır. ".repeat(
        6,
      ) +
      "</p></article>";
    const legitRes = classifyHttpResponse({
      status: 200,
      title: "HTTP 403 ve Erişim Engellendi Hatalarını Çözme Rehberi",
      bodySample: trArticle,
      contentType: "text/html",
    });
    expect(legitRes).toEqual({ blocked: false, status: "ok" });
  });

  it("Dal-3 G2: enforces HTTP >=400 never-ok invariant and detects 150-350 word PerimeterX/Akamai/Cloudflare/DataDome soft-blocks with 0% FP", () => {
    // 1. HARD INVARIANT: HTTP >= 400 NEVER returns status:"ok" even with a 600-word body!
    const big403Body = "<main><h1>Forbidden</h1><p>" + "Detailed server policy explanation text. ".repeat(120) + "</p></main>";
    for (const status of [400, 401, 403, 404, 429, 500, 503]) {
      const r = classifyHttpResponse({ status, title: "Error", bodySample: big403Body, contentType: "text/html" });
      expect(r.blocked, `HTTP ${status} must be blocked`).toBe(true);
      expect(r.status, `HTTP ${status} must never be ok`).not.toBe("ok");
    }

    // 2. PerimeterX / HUMAN Security ~180-word challenge page (HTTP 200 soft-block AND HTTP 403)
    const pxChallengeHtml =
      '<html><head><title>It needs a human touch</title><script>window._pxAppId="PX1234";</script></head>' +
      '<body><div id="px-captcha"></div><h1>It needs a human touch</h1>' +
      "<p>Before we continue, press &amp; hold to confirm you are a human (and not a bot). " +
      "Why did this happen? Please make sure your browser supports JavaScript and cookies and that you are not blocking them from loading. ".repeat(8) +
      "</p></body></html>";
    expect(classifyHttpResponse({ status: 403, title: "It needs a human touch", bodySample: pxChallengeHtml, contentType: "text/html" })).toMatchObject({
      blocked: true,
      status: "blocked",
      reason: "captcha",
    });
    expect(classifyHttpResponse({ status: 200, title: "It needs a human touch", bodySample: pxChallengeHtml, contentType: "text/html" })).toMatchObject({
      blocked: true,
      status: "blocked",
      reason: "captcha",
    });

    // 3. PerimeterX sensor + challenge copy without px-captcha div (~220 words HTTP 200)
    const pxCopyHtml =
      '<html><head><title>Access to this page has been denied</title><script>window._pxAppId="PX9999";</script></head>' +
      "<body><h1>Access to this page has been denied</h1><p>Press and hold to verify you are a human. " +
      "Suspicious activity detected from your network connection. Reference ID 998877. ".repeat(15) +
      "</p></body></html>";
    expect(classifyHttpResponse({ status: 200, title: "Access to this page has been denied", bodySample: pxCopyHtml, contentType: "text/html" })).toMatchObject({
      blocked: true,
      status: "blocked",
      reason: "captcha",
    });

    // 4. DataDome / Incapsula HTTP 200 interstitial (~200 words)
    const ddHtml =
      '<html><head><title>Verification</title><script src="https://dd.datadome.co/tags.js"></script></head>' +
      '<body><iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=abc"></iframe><p>' +
      "Please complete the security verification to continue browsing this catalog. ".repeat(15) +
      "</p></body></html>";
    expect(classifyHttpResponse({ status: 200, title: "Verification", bodySample: ddHtml, contentType: "text/html" })).toMatchObject({
      blocked: true,
      status: "blocked",
      reason: "captcha",
    });

    // 5. ZERO FALSE POSITIVES: normal HTTP 200 page that includes PerimeterX telemetry script (_pxAppId) and real content (>400 words)
    const normalPageWithPxTelemetry =
      '<html><head><title>Freelance Engineering Services Catalog</title><script>window._pxAppId="PX1234";</script></head>' +
      "<body><main><h1>Engineering Services</h1><p>" +
      "Browse experienced software developers, systems architects, and DevOps consultants for your next project. ".repeat(35) +
      "</p></main></body></html>";
    expect(
      classifyHttpResponse({
        status: 200,
        title: "Freelance Engineering Services Catalog",
        bodySample: normalPageWithPxTelemetry,
        contentType: "text/html",
      }),
    ).toEqual({ blocked: false, status: "ok" });

    // 6. ZERO FALSE POSITIVES: normal 200-word contact form with g-recaptcha (no block title, no challenge copy)
    const contactForm =
      '<html><head><title>Contact Acme Support</title></head><body><main><h1>Contact Us</h1><p>' +
      "Reach out to our engineering support team for billing questions, enterprise onboarding, or documentation feedback. ".repeat(10) +
      '</p><form><div class="g-recaptcha" data-sitekey="abc"></div></form></main></body></html>';
    expect(classifyHttpResponse({ status: 200, title: "Contact Acme Support", bodySample: contactForm, contentType: "text/html" })).toEqual({
      blocked: false,
      status: "ok",
    });
  });
});
