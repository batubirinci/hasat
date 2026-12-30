# Rehearse a recipe locally

Open a saved recipe in **Hasat masası → Tarifler → Prova** (English: **Recipes → Rehearse**). A connection to your own daemon loads the existing recipe; rehearsal itself runs in the extension tab. It does not visit the source URL, run the recipe, update a schedule, send output to a sink, or edit the original.

1. Attach a **non-personal local HTML fragment** with a few representative rows. Attach a JSON array of expected rows (string values, same row order, exactly the saved output field names). Alternatively select one multi-example JSON file in the format below. No expected values are inferred from the extraction being evaluated.
2. Rehearse. Examples with missing or ambiguous matches, unexpected values or an unexpected row count show a difference. Values are compared exactly after Hasat's usual DOM value reading, not normalized by this check.
3. Optionally try a new CSS selector for one or more fields in **Try a selector**. Rehearsing again compares saved and draft extraction against the same independent expectations. It never applies a draft selector to your recipe.
4. **Download report** explicitly saves a separate JSON report with the counts, draft selectors and up to the first 40 findings per outcome. **Cancel** discards in-memory samples and draft edits. Nothing is uploaded; reports can contain your expected/actual cell values. Use non-personal data only.

Example for a picked list with container `.catalog`, item `.product`, a `title` field reading `b` as text:

```json
{
  "kind": "hasat/rehearsal-sample",
  "version": 1,
  "examples": [{
    "name": "Spring layout",
    "html": "<section class='catalog'><article class='product'><b>Kupa</b></article></section>",
    "expected": [{"title": "Kupa"}]
  }]
}
```

**Scope:** picked list with explicit item and fixed fields, or fixed-element detail recipe; static fragment structure and text/attributes only. It reuses the product's item enumeration and cell extraction. It doesn't reproduce visibility, layout, remote state, run cleaning, networking, pagination, auto-discovery, interactions, relative URL resolution, XPath-only paths or cross-row selectors. If the needed recipe/step cannot be verified, there is no success claim. Supply a fragment, not a full document. Expected rows cannot be empty: a missing source must not pass a vacuous oracle. Up to 12 examples, 100 expected rows per example, 24 fields, 1,500 elements per fragment and 256 KiB per packed input; larger input is rejected.

**Repeat:** `npm ci && npm run build && npm run typecheck`; `npx --no-install vitest run extension/test/rehearsal*.test.*`. In a disposable environment with pinned Playwright Chromium and ffprobe: `node extension/scripts/rehearsal-frames.mjs && node extension/scripts/rehearsal-verify.mjs artifacts/recipe-rehearsal`. The compiled-extension workflow checks 20 unchanged and 20 disrupted scenarios, verifies no HTTP requests during rehearsal or remote attempts, checks that stored recipes/runs remain unchanged, records both languages and themes in compact and desktop views, and hashes every image/report/recording. An incomplete run is not acceptance.

The frame gate distinguishes normal paired loopback traffic during recipe loading from trial requests. Its permitted daemon, denied second loopback origin and reserved non-resolving hostname are synthetic. Page HTTP and WebSocket negative controls are intercepted before forwarding; the second origin independently counts TCP, HTTP and upgrade arrivals. A disabled schedule, a CSV sink, and a pre-existing synthetic export file are included in the before/save/cancel comparisons. This is not an OS-wide audit of all browser networking.
