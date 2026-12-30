import assert from "node:assert/strict";
import { assertReadable } from "./ux-wave2-visibility.mjs";
import { words } from "./ux-copy-metrics.mjs";

// These are language-bearing helpers only; site data, user input and elapsed time aren't copy.
export function budget(base, current, items, lang) {
  const results = {};
  for (const [key, pair] of Object.entries(items)) {
    const next = pair[lang === "tr" ? 0 : 1];
    assert.equal(current[key], next, lang + "/" + key);
    const before = words(base[key]), after = words(next);
    assert.ok(after < before, "no reduction: " + lang + "/" + key);
    results[key] = { before, after };
  }
  const sum = k => Object.values(results).reduce((n, r) => n + r[k], 0);
  assert.ok(sum("after") <= 0.80 * sum("before"), "combined helper reduction below 20%");
  return results;
}
export function compareFrames(before, after) {
  for (const k of ["key", "lang", "theme", "width", "height"]) assert.equal(after[k], before[k], k);
  assert.ok(before.words > after.words && after.words > 0, "unchanged, longer or missing helper");
  assert.ok(after.lines >= 1 && after.lines <= before.lines, "helper gained a line or vanished");
  assert.ok(after.visibleWords < before.visibleWords, "visible UI copy did not decrease");
  assert.deepEqual(after.controls, before.controls, "accessible controls changed");
  assertReadable(before.paint);assertReadable(after.paint);
  assert.deepEqual(after.paint,before.paint,"effective paint changed");
  for (const k of ["color", "backgroundColor", "fontSize", "fontWeight", "opacity", "lineHeight"]) {
    assert.equal(after.style[k], before.style[k], "changed legibility: " + k);
  }
}
export function chipVisibility(container, chips) {
  const visible = [], partial = [];
  for (const [i,c] of chips.entries()) {
    const overlap = Math.min(container.bottom, c.bottom) - Math.max(container.top, c.top);
    if (overlap <= 1) continue;
    if (overlap < c.bottom - c.top - 1) partial.push(i);
    else visible.push(i);
  }
  return {visible, partial};
}
