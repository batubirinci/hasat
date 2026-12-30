# Inspect a captured cell

In **Masa → Runs → a run**, select the small information button in a result cell (on a read-only grid you can also click cell text). Enter on the information button opens it; Escape closes the panel and returns focus. Double-click to edit continues to work. No network lookup is made when inspecting a cell.

New local list captures can show the short, unchanged value alongside a recognised label (definition, simple column header, adjacent label, or accessible label). This first version supports explicitly labelled prices, quantities, availability and colours. The label is the page's own, e.g. “Old price”, not a prediction based on CSS or a field name. Ambiguous, edited, derived, older, and daemon-only data can show **No source evidence** instead. No original page, cookies, URL or selectors are stored by this feature; CSV and permissions do not change.

Reproduce the visual test from the repository root with `npm ci`, `npx playwright install --with-deps chromium`, `npm run build` and `node extension/scripts/cell-source-frames.mjs`. Only a loopback fixture and a temporary clean profile are used. Open the `hasat-cell-source-frames` CI artifact for a timestamped action log, the observed screenshots, contact sheet and video. A missing browser or failed assertion is not a passing result.
