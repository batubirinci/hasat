# Hasat Troubleshooting, Blockers & Setup Reference

## `_reason` codes & `_next` guidance

Every non-`ok` row carries `_reason` and `_next` (runs also expose `reasons`, `run_reason`, `run_next`; `detect_lists`/`capture_api` expose `reason`/`next`):
- `robots_disallowed` / `robots_unreachable`: tell the user; use `respect_robots: false` + `robots_reason` only with explicit user permission. `robots_unreachable` retries after 60 s.
- `site_unreachable`: neither `robots.txt` nor site root answered (cached 60 s).
- `waf_challenge`: AWS WAF or Cloudflare challenge did not clear within 15 s; ask user before trying `browser: "chrome"`. In `json` mode, visit one page first so browser cookies clear WAF.
- `captcha`: needs a human (headless has no solver; Chrome extension solves `recaptcha_v2`, `hcaptcha`, `cloudflare_turnstile` only if the user enabled a solver key, max 10/run, never retry failed solves).
- `login_required`: HTTP 401 or sign-in wall; ask user before using `browser: "chrome"` or `use_session: true`. Never sign in yourself.
- `rate_limited`: lower `concurrency`, raise `delay_ms`, or retry later.
- `timeout`: raise `timeout_seconds` (up to 120). `details`/`text`/`contacts`/`images` auto-retry once (`2 tries`).
- `http_error` / `not_found` / `unsupported_format` / `empty` / `error`: follow `_next` directly.

## Blockers & `unblocker` policy

- Defaults: `consent_banner`, `age_verification`, `cloudflare_turnstile`, `waf_challenge` -> `handle` (15 s wait for auto-clearing WAF/CF); `newsletter_popup`, `other_popup`, `country_chooser` -> `warn`; `recaptcha_v2`, `hcaptcha`, `recaptcha_v3`, `datadome`, `custom_captcha` -> `error`.
- Override per run/recipe via `unblocker: {<category>: "handle"|"warn"|"error"}`. Never override a user-configured `"error"` policy without asking.

## Full error table

| Error contains | Fix |
|---|---|
| `No Chrome with the Hasat extension is connected` | Run `node daemon/dist/cli.mjs install-native` and reload the extension, paste `node daemon/dist/cli.mjs token` in Hasat masası -> Bağlantılar, or pass `browser: "headless"` |
| `Executable doesn't exist` (Playwright) | Run `npx playwright install chromium` |
| `extension build not found` | Run `npm run build` in the Hasat repo |
| `browser connected within` | Retry once; if repeated, run `npm run build` and `node daemon/dist/cli.mjs stop` |
| `Hasat daemon did not start on port` | Run `node daemon/dist/cli.mjs daemon` in a terminal to inspect startup error |
| `is in use — is another Hasat daemon running?` | Stop the conflicting daemon (`hasat stop` or `node daemon/dist/cli.mjs stop`) |
| `pagination.next_css is required` | Use `pagination: {method: "auto"}` or supply `next_css` |
| `no rows: no JSON response matched` / `holds no list of objects` | Use the endpoint or `items_path` named in the error |
| `robots.txt disallows` / `robots.txt unreachable` | Inform user; only pass `respect_robots: false` with `robots_reason` on explicit permission |
| `the site looks down or blocks this network` | Site failed both `robots.txt` and root HEAD; retry after 60 s or check network |
| `this URL returns` | Document is JSON/CSV/XML (not HTML); use `scrape mode: "json"` or `hasat fetch` |
| `not JSON, CSV or XML` | Document is HTML/image; use `read`, `mode: "text"`, or `mode: "details"` |
| `response too large` | CSV/XML >25 MB cap; narrow query with date/page/limit params |
| `asks to wait` / `kept answering` / `s waited` | Rate limited; lower `concurrency`, raise `delay_ms` / `json.retries`, or retry later |
| `not inside an allowed export folder` / `is inside HASAT_HOME` | Export without `dir` (uses `~/.hasat/exports/`) or add target to `export_dirs` in `~/.hasat/config.json` |
| `is a built-in column` / `another pattern is already named` | Warning: contacts custom pattern auto-renamed (`<name>_custom` or `_2`); rename manually if desired |
| `queued for 10 minutes` | Browser busy (3 concurrent runs max); `cancel_run` unneeded runs and start fewer at once |
| `page load timeout` | Raise `timeout_seconds` (up to 120) or try `browser: "chrome"` |
| `is not a Shopify store` | 404 = not Shopify; 401/403 = blocked `/products.json` — use `detect_lists` + `mode: "list"` or `capture_api` |
| `blocked:waf_challenge` / `(an AWS WAF CAPTCHA) needs a person` | Inform user; ask about `browser: "chrome"` (or let user solve CAPTCHA in Chrome) |
| `did you mean` / `that is the container of candidate` / `is not a valid css selector` | Pass the `item` named in the error or `use: {item, candidate}` from `detect_lists` |
| `pagination stopped at a sign-in wall` | Ask user before using `browser: "chrome"` or `use_session: true` |
| `a column name may not start with _` | Drop leading `_` (reserved for Hasat metadata columns) |
| `must be an http(s) URL` | Only `http://` and `https://` URLs are supported |

## Multi-harness Setup & Diagnostics

- `hasat doctor [--json]` checks Node >= 22.13, Chromium/Playwright, daemon env, and harness readiness with zero side effects.
- `hasat setup [--target claude|codex|agy|all] [--dry-run]` registers MCP, installs the progressive skill, and configures native Chrome pairing.
