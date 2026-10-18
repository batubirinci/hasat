# Ultimate Web Scraper v6.3.10 — Reverse-Engineering Findings

Target: Chrome extension `pdeldjlcnhallaapdggcmhpailpnnkmg`, version 6.3.10 (version_name 3.2), artifact sha256 `3ab35f4e…d389`.
Method: REA static analysis + runtime observation in an isolated Chrome 155 profile (extension loaded via CDP `Extensions.loadUnpacked`, panel driven via CDP, network recorded via CDP).
Purpose: behaviour spec for a clean-room open-source reimplementation. No code is copied; only behaviour, formats and parameters are documented.

## Evidence

| ID | What |
|---|---|
| `ev_84301cde…0659` | REA JS application graph, full directory (partial semantic coverage: node ceiling) |
| `ev_d247dafa…161d` | REA JS graph, 4 bundles, raised limits (495K AST nodes; sidepanel semantic graph exceeded budget) |
| `ev_76a7e416…6227` | REA passive page inspection of the target page during list selection |
| runtime | CDP UI walk + IndexedDB dumps of real automation payloads + network log |

Legend: **R** = observed at runtime, **S** = static code only, **R+S** = both.

## Architecture (R+S)

- MV3. Service worker `background.bundle.js` runs the automation engine. Side panel `sidepanel.html` is the React UI. `table.html` is the data table and export page. `pageElementPicker.bundle.js` is the in-page element picker.
- The panel targets the tab returned by `chrome.tabs.query({active, currentWindow})` and relies on `activeTab` (granted by the icon click). Host access `<all_urls>` is an optional permission.
- Storage: IndexedDB `ultimateWebScraperDB` with stores `automations` (run records, including the full config payload), `tableData` (column schema) and `tableRows` (one row per record). `chrome.storage.local` holds UI flags and `deviceId`. Panel `localStorage` holds the PostHog key and `appConfig`.
- Page injection is isolated-world. After selection no persistent DOM or storage footprint is left on the target page (REA `ev_76a7e416`; extension-origin scripts are policy-excluded by REA).
- Message API (SW): `START_AUTOMATION`, `STOP_AUTOMATION`, `AUTOMATION_ACTION`, `EXTRACT_SHOPIFY`, `WAKE_UP_BACKGROUND`, `PING_BACKGROUND`, `LICENSE_REGISTERED`, `BROADCAST_LICENSE_UPDATE`, open side panel.

## Tools (all screens walked at runtime)

| Tool | Status | Runner / action | Notes |
|---|---|---|---|
| List Extractor | **R** ran: 117 items / 11s (scroll), 117 items / 85s over 20 pages (pagination) | `listExtractor` / `EXTRACT_LIST` + `LOAD_MORE` | 1-click auto-detect of the repeating container; auto field extraction |
| Page Extractor | **R** ran: 117/117 URLs / ~200s, 0 failed | `pageExtractor` / `EXTRACT_PAGES` | URL source: CSV, previous extraction (Data Source), Sitemap Explorer |
| Email Extractor | **R** ran: 1 seed → 11 pages (deep scan d=1) | `EXTRACT_PAGES_EMAIL` | obfuscation regexes, mailto, sub-page crawl |
| Social Link Extractor | **R** screen; **S** config | `EXTRACT_PAGES_EMAIL` with social detection | 8 platforms + custom patterns |
| Shopify Extractor | **R** ran: allbirds, 692 products < 8s | `EXTRACT_SHOPIFY` | detection card: myshopify domain, product/collection counts, currency, location |
| Page Text Extractor | **R** screen; **S** config | `EXTRACT_PAGES_TEXT` | includeMetadata, cleanText, removeAds, removeNavigation |
| Image Downloader | **R** scan screen (no download run) | — | groups by dimensions (±15%), size categories, multi-column filename naming, auto-scroll, scan pages, import URLs |
| Google Maps | **S** only (PRO gate) | `EXTRACT_PAGES_GOOGLE_MAPS` | contact, location/coords, hours, images |
| Phone extraction | **S** only (hidden action) | `EXTRACT_PAGES_PHONE` | regex + `tel:` |
| Recipes | **R** screen; **S** format | — | import/export `*.recipe.json` |
| Sitemap Explorer | **R** button (no tree rendered on webscraper.io); **S** | — | reads `/sitemap.xml`, browsable tree, filter/search |
| Data table | **R** | — | search, sort, merge columns, edit/delete column, image gallery, filters |

## Exact runtime payloads (R, from IndexedDB `automations`)

### EXTRACT_LIST

```json
{"type":"EXTRACT_LIST","extractionMethod":"automatic",
 "allSelectors":[{"type":"selector","value":"div.col-lg-9 > div.row","byteSize":154398},
                 {"type":"xpath","value":"//div[3]/div[1]/div[2]/div[1]","byteSize":154398},
                 {"type":"selector","value":"div:nth-of-type(3) > div > div:nth-of-type(2) > div:nth-of-type(1)","byteSize":154398}],
 "selector":"div.col-lg-9 > div.row"}
```

Container fallbacks are semantic CSS, then positional XPath, then `nth-of-type` CSS. `byteSize` is outerHTML length, used to verify the match.

### LOAD_MORE — scroll (default)

`{"method":"scroll","attempts":3,"maxNoChanges":2,"contentLoadDelay":1000,"scrollDelay":50,"minScrollChange":100,"minHeightChange":100,"sampleSize":10}` → result method `infinite_scroll`, stop reason "reached bottom".

### LOAD_MORE — pagination (user clicks the "next" element once)

`{"method":"navigate","attempts":-1,"buttonSelectors":[6 fallbacks: text-XPath //a[contains(string(),"›")], class XPaths, CSS, aria-label],"expectedByteSize":164,"navigationDelay":1000,"contentLoadDelay":1000,"pageLoadDelay":1500,"urlChangeTimeout":5000,"urlChangePollInterval":100,"maxContentNoChange":1}`

All methods (S): `navigate`, `click_button`, `infinite_scroll`, `event`, `bulk_extraction`.

### EXTRACT_PAGES (+ "Automatic Extract" via schema.org/JSON-LD)

`config: {maxConcurrentTabs:1, delayBetweenRequests:1000, timeoutPerPage:30000, pageLoadTimeout:10000, preExtractionDelayMs:0, elementWaitTimeout:0, contentWaitMaxMs:8000, enableRandomization:false, randomizeDelays:true, delayRandomizationRange:50, minRandomDelay:500, maxRandomDelay:3000}`, `steps:[{kind:"action",actionId:"json_ld"}]` or `{kind:"elements",elements:[…]}`.

Automatic Extract detected `Product` and produced Name, Description, Price, Currency, Review Count and Type with no clicks.

Predefined actions: `json_ld` (Automatic Extract), `page_metadata` (title, description, image, site_name, page_type, author, published/modified date, keywords, canonical, language, title_tag, h1, favicon, robots, twitter_card, schema_types, all-meta JSON), `phone`, `google_maps` (PRO).

### EXTRACT_PAGES_EMAIL

`emailPatterns` (5): plain, `(at)`, `[at]`, `at … dot`, `AT … DOT`. Also `includeMailtoLinks`, `removeDuplicates`, `toLowerCase`, `basicValidation`, `domainFilters[]`, `enableSubPageScanning`, `maxDepth:1`, `subPageLinkSelectors:"a[href]"`, `stayOnDomain`, `maxLinksPerPage:10`, `contentWaitPollMs:600`, `contentWaitStablePolls:3`, `contentWaitEmptyPolls:5`, `enableSocialMediaDetection`, `socialMediaPlatforms{linkedin,twitter,facebook,instagram,youtube,tiktok,github,pinterest}`, `customSocialMediaPatterns`.

### Shopify (S endpoints, R behaviour)

`/meta.json` → `/products.json?limit=250&page=N` (or `/collections/{handle}/products.json`) → optional detail pass `/products/{handle}.js` (inventory, barcodes) → fallback `/sitemap.xml`. Options: `detailPass`, `inStockOnly`, `allowSitemapFallback`, `pageDelayMs`. Output is a Shopify-import CSV, with one row per variant.

## Recipe format (S) — import compatibility target

```json
{"kind":"ultimate-web-scraper/recipe","schemaVersion":1,"id":"rcp_<base36>_<rand>","name":"…","description":"",
 "toolType":"listExtractor|pageExtractor|emailExtractor|socialLinkExtractor|textExtractor",
 "createdAt":"ISO","updatedAt":"ISO","app":{"name":"Ultimate Web Scraper","version":"…"},
 "context":{"url":"…","title":"…","favicon":"…"},
 "automation":{"runnerType":"…","actions":[ /* payloads above, minus tabId/tabInfo/maxConcurrentTabs */ ],"metadata":{}}}
```

Tool → action map: listExtractor→EXTRACT_LIST; pageExtractor→EXTRACT_PAGES | EXTRACT_PAGES_GOOGLE_MAPS; email/social→EXTRACT_PAGES_EMAIL; text→EXTRACT_PAGES_TEXT.

## PRO gates and limits

| Gate | Behaviour | Source |
|---|---|---|
| `faster_extraction` | `maxConcurrentTabs` 1 → 5 ("5x faster") | R (UI) + S |
| `google_maps_extraction` | Maps action locked | S |
| Excel export | XLSX marked PRO in the export dialog | R |
| `freeDailyExportLimit: 1` | 1 export per day on free | R (remote config `api.pandaextract.com/api/config`) + S |
| `isClipboardProOnly` | currently `false` (remote override) | R |
| `scan_pages`, `import_urls` | upsell points in image/page tools | S |

Remote config (R): `{isClipboardCountdownEnabled, isStripeCheckout2Enabled, isClipboardProOnly:false, freeDailyExportLimit:1, showBlackFridayBanner, isCloudSigninEnabled, isNewPricingEnabled, isLifetimeV2Enabled}`.

## Cloud-only features (server side; code is not in the extension)

Endpoints (S): `/auth/{login,logout,register,me}`, `/billing/{portal,status}`, `/tasks`, `/workspaces`, `/tables/url-sources`, `/tables/:id/url-preview`, `/proxies/locations`, `/integrations`, `/integrations/google-sheets/spreadsheets`, `/oauth/grants`, `/mcp-tokens`, `/users/me/preferences`.

The CLOUD tab, DASHBOARD and "Connect with Claude" all open `cloud.ultimatewebscraper.com` and require an account (R). Their MCP is cloud-hosted (R: `/connect?mcp=claude`).

Cloud task modules (S, full registry):

| Module | Default |
|---|---|
| pageUnblocker | `captcha:"error"`, `overlay:"handle"`, `hardBlock:"error"`; overrides: consent_banner handle, newsletter_popup warn, country_chooser warn, age_verification handle, other_popup warn, **cloudflare_turnstile handle**, datadome/recaptcha_v2/v3/hcaptcha/custom_captcha **error**; `maxBlockersToProcess:2`, `minDelayBetweenAttempts:2000`, `detectionMode:"text"` |
| customCommands | "AI-powered actions before extraction": `{commands:[], onFailure:"continue", retry 2×/2s}` |
| cookiesStorage | clone the user's cookies + localStorage into the cloud browser |
| proxyConfiguration | `{proxyType:"isp"|"residential", country, city}` |
| userAgentConfiguration | device profile presets / current browser |
| dataCleaning | removeEmpty{Rows,Columns}, removeDuplicateColumns, removeSparseColumns (0.7), removeRepeatingColumns (0.999), sortColumnsByDensity |
| googleSheetsExport, webhookExport | post-run integrations |

Conclusion: the shipped "captcha solving" does **not** solve reCAPTCHA, hCaptcha or DataDome; the default marks them as errors. Only Cloudflare Turnstile and overlays are "handled". The handler code runs server-side and is not observable here.

## Telemetry (R+S)

PostHog SDK (key in panel localStorage) with ~100 tracked events (`cloud_task_submitted`, `recipe_saved`, `shopify_extraction_started`, …). During the observed free flows, the only extension-originated external requests were a YouTube thumbnail and `api.pandaextract.com/api/config`. The recorder may miss requests emitted before the service worker was attached.

## Observed defects (R)

- Data table columns are named after HTML tags (`SPAN`, `SPAN`) instead of semantics (price, review count).
- The Page/Email extractor progress shows "0% COMPLETE" and "0s ELAPSED" for the whole run.
- Free mode is strictly sequential (1 tab), ≈0.6 URL/s with a 1s fixed delay.

## Not covered / unknowns

- Cloud server behaviour (tasks, proxies, unblocker internals, customCommands AI): server-side, needs an account. Not observed.
- PRO-gated flows (Maps, 5-tab mode, XLSX) were not executed. Behaviour comes from static code only; the license check was not bypassed.
- Image download run, Load More `click_button` run, Text extractor run and the Sitemap Explorer tree were not executed. Configs come from static code.
- REA semantic graph coverage is partial (sidepanel bundle exceeded the result budget). Minified `fetch` call sites did not match as REA seeds.
