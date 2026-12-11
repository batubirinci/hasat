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
});
