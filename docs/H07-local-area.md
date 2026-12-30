# H07 · Local area selection
**Decision (2026-12-30).** After a complete table is available, select rows by a locally drawn polygon and export only the reviewed rows. No address lookup, tiles, geocoder, network permissions or source writes. The existing Export menu gains one item; setup instructions are folded away.

**Contract.** Defaults only for the Maps extractor’s exact `latitude` and `longitude` fields; otherwise the user chooses the two distinct fields. Planar longitude/latitude schematic, not a basemap. Limits: valid source coordinates within geographic domains and 7 decimal places; separate missing/invalid counts; refuse valid locations spanning more than 60° on either axis or outside ±85° latitude (including antimeridian-spanning sets). Up to 128 vertices. Reject empty, collinear, self-crossing, self-touching and reversed-overlap polygons. Retain boundary points, duplicates and original positions. An empty selection never downloads. CSV uses existing spreadsheet guards; no metadata column is inserted into source/export. Selection confirmation and download independently check freshness of the complete source; a changed or unreadable source blocks delivery.

**Acceptance, not a release claim.** RED fixture on exact 963fdd16a104c62e57b0a1acdfc584cbb88494f0: the existing completed table has no area option. Python's independent reference uses a rectangle's coordinate inequalities, not the product winding algorithm. It tests 50 points (24 inside, 10 boundary, 16 outside), 2 missing + 2 malformed rows, duplicates, original sort, newline/quotes/Unicode and spreadsheet formula text. Browser acceptance compares actual downloaded bytes and full list, permits neither generated frames nor external requests, and requires offline Chromium, before/after frames and decoded moving video for EN/TR × narrow/wide × light/dark on baseline and candidate. Existing workflows remain enabled; the GitHub run and reviewer decide final acceptance.

**Actual browser regression (2026-12-30).** Official push artifact 18266067961 (SHA256
`1b022169d4a48648c753ca4803e24a77266d8871834ee752def7bac6effc57cf`, PR head
`a4ebdfc61702a45a0230a3046da4ccc1a5d18a85`) recorded 306 images. Six had a left edge at
−7.078125 px on English 390 px: two frozen baseline frames and four candidate frames.
The shared export popup was right-aligned without checking the left viewport edge.
The correction keeps the entire popup inside the viewport, including on resize, without
reducing the item size or changing its keyboard interaction. Verification of the unchanged
baseline explicitly records its two left-edge RED frames; the candidate must have no
geometry failures. All other frame geometry, nine-point hit testing, contrast, focus,
video and independent CSV requirements still apply; every actual popup item is also checked.
