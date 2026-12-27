# Distributed Web Extraction Engine — Architecture & Protocol Specification v4.2

> Anchor: `S1_LARGE_DOC_START_ANCHOR_V42`

This reference specification defines transport negotiation, streaming byte budgets, DOM normalization, table serialization, and fidelity verification for high-throughput autonomous coding agents.


## 1. Subsystem 01: Deterministic Pipeline Stage & Invariants

### 1.1 Ingestion & Memory Guarantees

Stage 01 enforces strict bounded-memory ingestion with backpressure threshold 256 KiB and checksum verification tag `S1_SECTION_01_FACT_TOKEN_1037`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=2 parallel workers), per-host token buckets enforce a minimum inter-request delay of 50 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 1.2 Structural Fidelity & Cross-References

Sub-stage 01.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 01](#section-01) and the [API Reference](/s1/api-reference#endpoint-01) as well as the [Structured Catalog](/s4/catalog?page=2).

#### 1.2.1 Telemetry & Token Economy

Sub-stage 01.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.75. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```python
async def fetch_batch(urls: list[str], concurrency: int = 4) -> list[dict]:
    sem = asyncio.Semaphore(concurrency)
    async def _one(u: str) -> dict:
        async with sem:
            return {'url': u, 'status': 200, 'bytes': 4096}
    return await asyncio.gather(*(_one(u) for u in urls))
```


- Invariant `INV-01-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 01 (error tolerance = 0.00%, checksum seed = `0x0065`).
- Invariant `INV-01-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 01 (error tolerance = 0.00%, checksum seed = `0x0066`).
- Invariant `INV-01-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 01 (error tolerance = 0.00%, checksum seed = `0x0067`).
- Invariant `INV-01-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 01 (error tolerance = 0.00%, checksum seed = `0x0068`).
- Invariant `INV-01-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 01 (error tolerance = 0.00%, checksum seed = `0x0069`).
- Invariant `INV-01-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 01 (error tolerance = 0.00%, checksum seed = `0x006A`).
- Invariant `INV-01-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 01 (error tolerance = 0.00%, checksum seed = `0x006B`).
- Invariant `INV-01-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 01 (error tolerance = 0.00%, checksum seed = `0x006C`).
- Invariant `INV-01-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 01 (error tolerance = 0.00%, checksum seed = `0x006D`).
- Invariant `INV-01-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 01 (error tolerance = 0.00%, checksum seed = `0x006E`).
- Invariant `INV-01-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 01 (error tolerance = 0.00%, checksum seed = `0x006F`).
- Invariant `INV-01-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 01 (error tolerance = 0.00%, checksum seed = `0x0070`).


## 2. Subsystem 02: Deterministic Pipeline Stage & Invariants

### 2.1 Ingestion & Memory Guarantees

Stage 02 enforces strict bounded-memory ingestion with backpressure threshold 512 KiB and checksum verification tag `S1_SECTION_02_FACT_TOKEN_1074`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=3 parallel workers), per-host token buckets enforce a minimum inter-request delay of 100 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 2.2 Structural Fidelity & Cross-References

Sub-stage 02.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 01](#section-01) and the [API Reference](/s1/api-reference#endpoint-02) as well as the [Structured Catalog](/s4/catalog?page=3).

#### 2.2.1 Telemetry & Token Economy

Sub-stage 02.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.78. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```typescript
export interface ExtractionVerdict {
  readonly status: 'ok' | 'partial' | 'blocked';
  readonly reason?: string;
  readonly coverageRatio: number;
  readonly tokenCount: number;
}
export function isSilentTruncation(actual: number, expected: number): boolean {
  return expected > 0 && actual / expected < 0.85;
}
```


- Invariant `INV-02-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 02 (error tolerance = 0.00%, checksum seed = `0x00C9`).
- Invariant `INV-02-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 02 (error tolerance = 0.00%, checksum seed = `0x00CA`).
- Invariant `INV-02-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 02 (error tolerance = 0.00%, checksum seed = `0x00CB`).
- Invariant `INV-02-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 02 (error tolerance = 0.00%, checksum seed = `0x00CC`).
- Invariant `INV-02-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 02 (error tolerance = 0.00%, checksum seed = `0x00CD`).
- Invariant `INV-02-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 02 (error tolerance = 0.00%, checksum seed = `0x00CE`).
- Invariant `INV-02-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 02 (error tolerance = 0.00%, checksum seed = `0x00CF`).
- Invariant `INV-02-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 02 (error tolerance = 0.00%, checksum seed = `0x00D0`).
- Invariant `INV-02-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 02 (error tolerance = 0.00%, checksum seed = `0x00D1`).
- Invariant `INV-02-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 02 (error tolerance = 0.00%, checksum seed = `0x00D2`).
- Invariant `INV-02-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 02 (error tolerance = 0.00%, checksum seed = `0x00D3`).
- Invariant `INV-02-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 02 (error tolerance = 0.00%, checksum seed = `0x00D4`).


## 3. Subsystem 03: Deterministic Pipeline Stage & Invariants

### 3.1 Ingestion & Memory Guarantees

Stage 03 enforces strict bounded-memory ingestion with backpressure threshold 768 KiB and checksum verification tag `S1_SECTION_03_FACT_TOKEN_1111`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=4 parallel workers), per-host token buckets enforce a minimum inter-request delay of 150 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 3.2 Structural Fidelity & Cross-References

Sub-stage 03.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 02](#section-02) and the [API Reference](/s1/api-reference#endpoint-03) as well as the [Structured Catalog](/s4/catalog?page=4).

#### 3.2.1 Telemetry & Token Economy

Sub-stage 03.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.81. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```go
func StreamBounded(r io.Reader, limit int64) ([]byte, bool, error) {
	lr := io.LimitReader(r, limit+1)
	buf, err := io.ReadAll(lr)
	if err != nil {
		return nil, false, err
	}
	if int64(len(buf)) > limit {
		return buf[:limit], true, nil
	}
	return buf, false, nil
}
```


#### Table 1: Stage 03 Parameter & SLA Matrix

| Metric ID | Component | Budget (KiB) | Target p95 (ms) | Failure Mode | Verification Oracle |
| --- | --- | ---: | ---: | --- | --- |
| M-101 | HeaderNegotiator | 16 | 15 | fallback_html | content_type_check |
| M-102 | StreamGuard | 1024 | 50 | bounded_abort | byte_cap_check |
| M-103 | TableSerializer | 128 | 20 | cell_alignment | cell_f1_check |
| M-104 | CodeFenceKeeper | 64 | 10 | lang_loss | ast_fence_check |


- Invariant `INV-03-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 03 (error tolerance = 0.00%, checksum seed = `0x012D`).
- Invariant `INV-03-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 03 (error tolerance = 0.00%, checksum seed = `0x012E`).
- Invariant `INV-03-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 03 (error tolerance = 0.00%, checksum seed = `0x012F`).
- Invariant `INV-03-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 03 (error tolerance = 0.00%, checksum seed = `0x0130`).
- Invariant `INV-03-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 03 (error tolerance = 0.00%, checksum seed = `0x0131`).
- Invariant `INV-03-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 03 (error tolerance = 0.00%, checksum seed = `0x0132`).
- Invariant `INV-03-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 03 (error tolerance = 0.00%, checksum seed = `0x0133`).
- Invariant `INV-03-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 03 (error tolerance = 0.00%, checksum seed = `0x0134`).
- Invariant `INV-03-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 03 (error tolerance = 0.00%, checksum seed = `0x0135`).
- Invariant `INV-03-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 03 (error tolerance = 0.00%, checksum seed = `0x0136`).
- Invariant `INV-03-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 03 (error tolerance = 0.00%, checksum seed = `0x0137`).
- Invariant `INV-03-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 03 (error tolerance = 0.00%, checksum seed = `0x0138`).


## 4. Subsystem 04: Deterministic Pipeline Stage & Invariants

### 4.1 Ingestion & Memory Guarantees

Stage 04 enforces strict bounded-memory ingestion with backpressure threshold 1024 KiB and checksum verification tag `S1_SECTION_04_FACT_TOKEN_1148`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=5 parallel workers), per-host token buckets enforce a minimum inter-request delay of 200 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 4.2 Structural Fidelity & Cross-References

Sub-stage 04.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 03](#section-03) and the [API Reference](/s1/api-reference#endpoint-04) as well as the [Structured Catalog](/s4/catalog?page=1).

#### 4.2.1 Telemetry & Token Economy

Sub-stage 04.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.84. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```sql
SELECT r.stratum, COUNT(*) AS runs, PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY r.latency_ms) AS p50_ms,
       AVG(r.content_f1) AS mean_f1
FROM edd_eval_runs r
JOIN edd_targets t ON t.target_id = r.target_id
WHERE r.dataset_split = 'dev_replay'
GROUP BY r.stratum
ORDER BY r.stratum ASC;
```


- Invariant `INV-04-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 04 (error tolerance = 0.00%, checksum seed = `0x0191`).
- Invariant `INV-04-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 04 (error tolerance = 0.00%, checksum seed = `0x0192`).
- Invariant `INV-04-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 04 (error tolerance = 0.00%, checksum seed = `0x0193`).
- Invariant `INV-04-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 04 (error tolerance = 0.00%, checksum seed = `0x0194`).
- Invariant `INV-04-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 04 (error tolerance = 0.00%, checksum seed = `0x0195`).
- Invariant `INV-04-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 04 (error tolerance = 0.00%, checksum seed = `0x0196`).
- Invariant `INV-04-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 04 (error tolerance = 0.00%, checksum seed = `0x0197`).
- Invariant `INV-04-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 04 (error tolerance = 0.00%, checksum seed = `0x0198`).
- Invariant `INV-04-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 04 (error tolerance = 0.00%, checksum seed = `0x0199`).
- Invariant `INV-04-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 04 (error tolerance = 0.00%, checksum seed = `0x019A`).
- Invariant `INV-04-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 04 (error tolerance = 0.00%, checksum seed = `0x019B`).
- Invariant `INV-04-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 04 (error tolerance = 0.00%, checksum seed = `0x019C`).


## 5. Subsystem 05: Deterministic Pipeline Stage & Invariants

### 5.1 Ingestion & Memory Guarantees

Stage 05 enforces strict bounded-memory ingestion with backpressure threshold 1280 KiB and checksum verification tag `S1_SECTION_05_FACT_TOKEN_1185`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=6 parallel workers), per-host token buckets enforce a minimum inter-request delay of 250 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 5.2 Structural Fidelity & Cross-References

Sub-stage 05.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 04](#section-04) and the [API Reference](/s1/api-reference#endpoint-05) as well as the [Structured Catalog](/s4/catalog?page=2).

#### 5.2.1 Telemetry & Token Economy

Sub-stage 05.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.72. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```bash
curl -sS -H 'Accept: text/markdown, text/html;q=0.9' \
  --max-time 15 --max-filesize 10485760 \
  http://127.0.0.1:18821/s1/negotiated-doc | wc -c
```


- Invariant `INV-05-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 05 (error tolerance = 0.00%, checksum seed = `0x01F5`).
- Invariant `INV-05-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 05 (error tolerance = 0.00%, checksum seed = `0x01F6`).
- Invariant `INV-05-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 05 (error tolerance = 0.00%, checksum seed = `0x01F7`).
- Invariant `INV-05-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 05 (error tolerance = 0.00%, checksum seed = `0x01F8`).
- Invariant `INV-05-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 05 (error tolerance = 0.00%, checksum seed = `0x01F9`).
- Invariant `INV-05-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 05 (error tolerance = 0.00%, checksum seed = `0x01FA`).
- Invariant `INV-05-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 05 (error tolerance = 0.00%, checksum seed = `0x01FB`).
- Invariant `INV-05-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 05 (error tolerance = 0.00%, checksum seed = `0x01FC`).
- Invariant `INV-05-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 05 (error tolerance = 0.00%, checksum seed = `0x01FD`).
- Invariant `INV-05-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 05 (error tolerance = 0.00%, checksum seed = `0x01FE`).
- Invariant `INV-05-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 05 (error tolerance = 0.00%, checksum seed = `0x01FF`).
- Invariant `INV-05-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 05 (error tolerance = 0.00%, checksum seed = `0x0200`).


## 6. Subsystem 06: Deterministic Pipeline Stage & Invariants

### 6.1 Ingestion & Memory Guarantees

Stage 06 enforces strict bounded-memory ingestion with backpressure threshold 1536 KiB and checksum verification tag `S1_SECTION_06_FACT_TOKEN_1222`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=7 parallel workers), per-host token buckets enforce a minimum inter-request delay of 300 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 6.2 Structural Fidelity & Cross-References

Sub-stage 06.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 05](#section-05) and the [API Reference](/s1/api-reference#endpoint-06) as well as the [Structured Catalog](/s4/catalog?page=3).

#### 6.2.1 Telemetry & Token Economy

Sub-stage 06.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.75. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```python
async def fetch_batch(urls: list[str], concurrency: int = 4) -> list[dict]:
    sem = asyncio.Semaphore(concurrency)
    async def _one(u: str) -> dict:
        async with sem:
            return {'url': u, 'status': 200, 'bytes': 4096}
    return await asyncio.gather(*(_one(u) for u in urls))
```


#### Table 2: Stage 06 Parameter & SLA Matrix

| Metric ID | Component | Budget (KiB) | Target p95 (ms) | Failure Mode | Verification Oracle |
| --- | --- | ---: | ---: | --- | --- |
| M-201 | HeaderNegotiator | 32 | 18 | fallback_html | content_type_check |
| M-202 | StreamGuard | 2048 | 55 | bounded_abort | byte_cap_check |
| M-203 | TableSerializer | 256 | 22 | cell_alignment | cell_f1_check |
| M-204 | CodeFenceKeeper | 128 | 11 | lang_loss | ast_fence_check |


- Invariant `INV-06-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 06 (error tolerance = 0.00%, checksum seed = `0x0259`).
- Invariant `INV-06-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 06 (error tolerance = 0.00%, checksum seed = `0x025A`).
- Invariant `INV-06-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 06 (error tolerance = 0.00%, checksum seed = `0x025B`).
- Invariant `INV-06-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 06 (error tolerance = 0.00%, checksum seed = `0x025C`).
- Invariant `INV-06-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 06 (error tolerance = 0.00%, checksum seed = `0x025D`).
- Invariant `INV-06-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 06 (error tolerance = 0.00%, checksum seed = `0x025E`).
- Invariant `INV-06-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 06 (error tolerance = 0.00%, checksum seed = `0x025F`).
- Invariant `INV-06-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 06 (error tolerance = 0.00%, checksum seed = `0x0260`).
- Invariant `INV-06-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 06 (error tolerance = 0.00%, checksum seed = `0x0261`).
- Invariant `INV-06-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 06 (error tolerance = 0.00%, checksum seed = `0x0262`).
- Invariant `INV-06-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 06 (error tolerance = 0.00%, checksum seed = `0x0263`).
- Invariant `INV-06-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 06 (error tolerance = 0.00%, checksum seed = `0x0264`).


## 7. Subsystem 07: Deterministic Pipeline Stage & Invariants

### 7.1 Ingestion & Memory Guarantees

Stage 07 enforces strict bounded-memory ingestion with backpressure threshold 1792 KiB and checksum verification tag `S1_SECTION_07_FACT_TOKEN_1259`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=8 parallel workers), per-host token buckets enforce a minimum inter-request delay of 350 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 7.2 Structural Fidelity & Cross-References

Sub-stage 07.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 06](#section-06) and the [API Reference](/s1/api-reference#endpoint-07) as well as the [Structured Catalog](/s4/catalog?page=4).

#### 7.2.1 Telemetry & Token Economy

Sub-stage 07.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.78. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```typescript
export interface ExtractionVerdict {
  readonly status: 'ok' | 'partial' | 'blocked';
  readonly reason?: string;
  readonly coverageRatio: number;
  readonly tokenCount: number;
}
export function isSilentTruncation(actual: number, expected: number): boolean {
  return expected > 0 && actual / expected < 0.85;
}
```


- Invariant `INV-07-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 07 (error tolerance = 0.00%, checksum seed = `0x02BD`).
- Invariant `INV-07-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 07 (error tolerance = 0.00%, checksum seed = `0x02BE`).
- Invariant `INV-07-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 07 (error tolerance = 0.00%, checksum seed = `0x02BF`).
- Invariant `INV-07-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 07 (error tolerance = 0.00%, checksum seed = `0x02C0`).
- Invariant `INV-07-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 07 (error tolerance = 0.00%, checksum seed = `0x02C1`).
- Invariant `INV-07-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 07 (error tolerance = 0.00%, checksum seed = `0x02C2`).
- Invariant `INV-07-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 07 (error tolerance = 0.00%, checksum seed = `0x02C3`).
- Invariant `INV-07-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 07 (error tolerance = 0.00%, checksum seed = `0x02C4`).
- Invariant `INV-07-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 07 (error tolerance = 0.00%, checksum seed = `0x02C5`).
- Invariant `INV-07-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 07 (error tolerance = 0.00%, checksum seed = `0x02C6`).
- Invariant `INV-07-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 07 (error tolerance = 0.00%, checksum seed = `0x02C7`).
- Invariant `INV-07-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 07 (error tolerance = 0.00%, checksum seed = `0x02C8`).


## 8. Subsystem 08: Deterministic Pipeline Stage & Invariants

### 8.1 Ingestion & Memory Guarantees

Stage 08 enforces strict bounded-memory ingestion with backpressure threshold 2048 KiB and checksum verification tag `S1_SECTION_08_FACT_TOKEN_1296`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=1 parallel workers), per-host token buckets enforce a minimum inter-request delay of 400 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 8.2 Structural Fidelity & Cross-References

Sub-stage 08.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 07](#section-07) and the [API Reference](/s1/api-reference#endpoint-08) as well as the [Structured Catalog](/s4/catalog?page=1).

#### 8.2.1 Telemetry & Token Economy

Sub-stage 08.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.81. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```go
func StreamBounded(r io.Reader, limit int64) ([]byte, bool, error) {
	lr := io.LimitReader(r, limit+1)
	buf, err := io.ReadAll(lr)
	if err != nil {
		return nil, false, err
	}
	if int64(len(buf)) > limit {
		return buf[:limit], true, nil
	}
	return buf, false, nil
}
```


- Invariant `INV-08-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 08 (error tolerance = 0.00%, checksum seed = `0x0321`).
- Invariant `INV-08-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 08 (error tolerance = 0.00%, checksum seed = `0x0322`).
- Invariant `INV-08-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 08 (error tolerance = 0.00%, checksum seed = `0x0323`).
- Invariant `INV-08-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 08 (error tolerance = 0.00%, checksum seed = `0x0324`).
- Invariant `INV-08-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 08 (error tolerance = 0.00%, checksum seed = `0x0325`).
- Invariant `INV-08-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 08 (error tolerance = 0.00%, checksum seed = `0x0326`).
- Invariant `INV-08-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 08 (error tolerance = 0.00%, checksum seed = `0x0327`).
- Invariant `INV-08-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 08 (error tolerance = 0.00%, checksum seed = `0x0328`).
- Invariant `INV-08-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 08 (error tolerance = 0.00%, checksum seed = `0x0329`).
- Invariant `INV-08-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 08 (error tolerance = 0.00%, checksum seed = `0x032A`).
- Invariant `INV-08-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 08 (error tolerance = 0.00%, checksum seed = `0x032B`).
- Invariant `INV-08-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 08 (error tolerance = 0.00%, checksum seed = `0x032C`).


## 9. Subsystem 09: Deterministic Pipeline Stage & Invariants

### 9.1 Ingestion & Memory Guarantees

Stage 09 enforces strict bounded-memory ingestion with backpressure threshold 2304 KiB and checksum verification tag `S1_SECTION_09_FACT_TOKEN_1333`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=2 parallel workers), per-host token buckets enforce a minimum inter-request delay of 450 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 9.2 Structural Fidelity & Cross-References

Sub-stage 09.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 08](#section-08) and the [API Reference](/s1/api-reference#endpoint-09) as well as the [Structured Catalog](/s4/catalog?page=2).

#### 9.2.1 Telemetry & Token Economy

Sub-stage 09.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.84. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```sql
SELECT r.stratum, COUNT(*) AS runs, PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY r.latency_ms) AS p50_ms,
       AVG(r.content_f1) AS mean_f1
FROM edd_eval_runs r
JOIN edd_targets t ON t.target_id = r.target_id
WHERE r.dataset_split = 'dev_replay'
GROUP BY r.stratum
ORDER BY r.stratum ASC;
```


#### Table 3: Stage 09 Parameter & SLA Matrix

| Metric ID | Component | Budget (KiB) | Target p95 (ms) | Failure Mode | Verification Oracle |
| --- | --- | ---: | ---: | --- | --- |
| M-301 | HeaderNegotiator | 48 | 21 | fallback_html | content_type_check |
| M-302 | StreamGuard | 3072 | 60 | bounded_abort | byte_cap_check |
| M-303 | TableSerializer | 384 | 24 | cell_alignment | cell_f1_check |
| M-304 | CodeFenceKeeper | 192 | 12 | lang_loss | ast_fence_check |


- Invariant `INV-09-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 09 (error tolerance = 0.00%, checksum seed = `0x0385`).
- Invariant `INV-09-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 09 (error tolerance = 0.00%, checksum seed = `0x0386`).
- Invariant `INV-09-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 09 (error tolerance = 0.00%, checksum seed = `0x0387`).
- Invariant `INV-09-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 09 (error tolerance = 0.00%, checksum seed = `0x0388`).
- Invariant `INV-09-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 09 (error tolerance = 0.00%, checksum seed = `0x0389`).
- Invariant `INV-09-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 09 (error tolerance = 0.00%, checksum seed = `0x038A`).
- Invariant `INV-09-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 09 (error tolerance = 0.00%, checksum seed = `0x038B`).
- Invariant `INV-09-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 09 (error tolerance = 0.00%, checksum seed = `0x038C`).
- Invariant `INV-09-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 09 (error tolerance = 0.00%, checksum seed = `0x038D`).
- Invariant `INV-09-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 09 (error tolerance = 0.00%, checksum seed = `0x038E`).
- Invariant `INV-09-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 09 (error tolerance = 0.00%, checksum seed = `0x038F`).
- Invariant `INV-09-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 09 (error tolerance = 0.00%, checksum seed = `0x0390`).


## 10. Subsystem 10: Deterministic Pipeline Stage & Invariants

### 10.1 Ingestion & Memory Guarantees

Stage 10 enforces strict bounded-memory ingestion with backpressure threshold 2560 KiB and checksum verification tag `S1_SECTION_10_FACT_TOKEN_1370`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=3 parallel workers), per-host token buckets enforce a minimum inter-request delay of 500 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 10.2 Structural Fidelity & Cross-References

Sub-stage 10.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 09](#section-09) and the [API Reference](/s1/api-reference#endpoint-10) as well as the [Structured Catalog](/s4/catalog?page=3).

#### 10.2.1 Telemetry & Token Economy

Sub-stage 10.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.72. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```bash
curl -sS -H 'Accept: text/markdown, text/html;q=0.9' \
  --max-time 15 --max-filesize 10485760 \
  http://127.0.0.1:18821/s1/negotiated-doc | wc -c
```


- Invariant `INV-10-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 10 (error tolerance = 0.00%, checksum seed = `0x03E9`).
- Invariant `INV-10-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 10 (error tolerance = 0.00%, checksum seed = `0x03EA`).
- Invariant `INV-10-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 10 (error tolerance = 0.00%, checksum seed = `0x03EB`).
- Invariant `INV-10-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 10 (error tolerance = 0.00%, checksum seed = `0x03EC`).
- Invariant `INV-10-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 10 (error tolerance = 0.00%, checksum seed = `0x03ED`).
- Invariant `INV-10-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 10 (error tolerance = 0.00%, checksum seed = `0x03EE`).
- Invariant `INV-10-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 10 (error tolerance = 0.00%, checksum seed = `0x03EF`).
- Invariant `INV-10-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 10 (error tolerance = 0.00%, checksum seed = `0x03F0`).
- Invariant `INV-10-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 10 (error tolerance = 0.00%, checksum seed = `0x03F1`).
- Invariant `INV-10-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 10 (error tolerance = 0.00%, checksum seed = `0x03F2`).
- Invariant `INV-10-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 10 (error tolerance = 0.00%, checksum seed = `0x03F3`).
- Invariant `INV-10-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 10 (error tolerance = 0.00%, checksum seed = `0x03F4`).


## 11. Subsystem 11: Deterministic Pipeline Stage & Invariants

### 11.1 Ingestion & Memory Guarantees

Stage 11 enforces strict bounded-memory ingestion with backpressure threshold 2816 KiB and checksum verification tag `S1_SECTION_11_FACT_TOKEN_1407`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=4 parallel workers), per-host token buckets enforce a minimum inter-request delay of 550 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 11.2 Structural Fidelity & Cross-References

Sub-stage 11.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 10](#section-10) and the [API Reference](/s1/api-reference#endpoint-11) as well as the [Structured Catalog](/s4/catalog?page=4).

#### 11.2.1 Telemetry & Token Economy

Sub-stage 11.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.75. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```python
async def fetch_batch(urls: list[str], concurrency: int = 4) -> list[dict]:
    sem = asyncio.Semaphore(concurrency)
    async def _one(u: str) -> dict:
        async with sem:
            return {'url': u, 'status': 200, 'bytes': 4096}
    return await asyncio.gather(*(_one(u) for u in urls))
```


- Invariant `INV-11-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 11 (error tolerance = 0.00%, checksum seed = `0x044D`).
- Invariant `INV-11-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 11 (error tolerance = 0.00%, checksum seed = `0x044E`).
- Invariant `INV-11-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 11 (error tolerance = 0.00%, checksum seed = `0x044F`).
- Invariant `INV-11-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 11 (error tolerance = 0.00%, checksum seed = `0x0450`).
- Invariant `INV-11-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 11 (error tolerance = 0.00%, checksum seed = `0x0451`).
- Invariant `INV-11-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 11 (error tolerance = 0.00%, checksum seed = `0x0452`).
- Invariant `INV-11-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 11 (error tolerance = 0.00%, checksum seed = `0x0453`).
- Invariant `INV-11-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 11 (error tolerance = 0.00%, checksum seed = `0x0454`).
- Invariant `INV-11-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 11 (error tolerance = 0.00%, checksum seed = `0x0455`).
- Invariant `INV-11-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 11 (error tolerance = 0.00%, checksum seed = `0x0456`).
- Invariant `INV-11-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 11 (error tolerance = 0.00%, checksum seed = `0x0457`).
- Invariant `INV-11-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 11 (error tolerance = 0.00%, checksum seed = `0x0458`).


## 12. Subsystem 12: Deterministic Pipeline Stage & Invariants

### 12.1 Ingestion & Memory Guarantees

Stage 12 enforces strict bounded-memory ingestion with backpressure threshold 3072 KiB and checksum verification tag `S1_SECTION_12_FACT_TOKEN_1444`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=5 parallel workers), per-host token buckets enforce a minimum inter-request delay of 600 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 12.2 Structural Fidelity & Cross-References

Sub-stage 12.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 11](#section-11) and the [API Reference](/s1/api-reference#endpoint-12) as well as the [Structured Catalog](/s4/catalog?page=1).

#### 12.2.1 Telemetry & Token Economy

Sub-stage 12.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.78. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```typescript
export interface ExtractionVerdict {
  readonly status: 'ok' | 'partial' | 'blocked';
  readonly reason?: string;
  readonly coverageRatio: number;
  readonly tokenCount: number;
}
export function isSilentTruncation(actual: number, expected: number): boolean {
  return expected > 0 && actual / expected < 0.85;
}
```


#### Table 4: Stage 12 Parameter & SLA Matrix

| Metric ID | Component | Budget (KiB) | Target p95 (ms) | Failure Mode | Verification Oracle |
| --- | --- | ---: | ---: | --- | --- |
| M-401 | HeaderNegotiator | 64 | 24 | fallback_html | content_type_check |
| M-402 | StreamGuard | 4096 | 65 | bounded_abort | byte_cap_check |
| M-403 | TableSerializer | 512 | 26 | cell_alignment | cell_f1_check |
| M-404 | CodeFenceKeeper | 256 | 13 | lang_loss | ast_fence_check |


- Invariant `INV-12-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 12 (error tolerance = 0.00%, checksum seed = `0x04B1`).
- Invariant `INV-12-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 12 (error tolerance = 0.00%, checksum seed = `0x04B2`).
- Invariant `INV-12-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 12 (error tolerance = 0.00%, checksum seed = `0x04B3`).
- Invariant `INV-12-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 12 (error tolerance = 0.00%, checksum seed = `0x04B4`).
- Invariant `INV-12-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 12 (error tolerance = 0.00%, checksum seed = `0x04B5`).
- Invariant `INV-12-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 12 (error tolerance = 0.00%, checksum seed = `0x04B6`).
- Invariant `INV-12-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 12 (error tolerance = 0.00%, checksum seed = `0x04B7`).
- Invariant `INV-12-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 12 (error tolerance = 0.00%, checksum seed = `0x04B8`).
- Invariant `INV-12-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 12 (error tolerance = 0.00%, checksum seed = `0x04B9`).
- Invariant `INV-12-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 12 (error tolerance = 0.00%, checksum seed = `0x04BA`).
- Invariant `INV-12-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 12 (error tolerance = 0.00%, checksum seed = `0x04BB`).
- Invariant `INV-12-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 12 (error tolerance = 0.00%, checksum seed = `0x04BC`).


## 13. Subsystem 13: Deterministic Pipeline Stage & Invariants

### 13.1 Ingestion & Memory Guarantees

Stage 13 enforces strict bounded-memory ingestion with backpressure threshold 3328 KiB and checksum verification tag `S1_SECTION_13_FACT_TOKEN_1481`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=6 parallel workers), per-host token buckets enforce a minimum inter-request delay of 650 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 13.2 Structural Fidelity & Cross-References

Sub-stage 13.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 12](#section-12) and the [API Reference](/s1/api-reference#endpoint-13) as well as the [Structured Catalog](/s4/catalog?page=2).

#### 13.2.1 Telemetry & Token Economy

Sub-stage 13.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.81. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```go
func StreamBounded(r io.Reader, limit int64) ([]byte, bool, error) {
	lr := io.LimitReader(r, limit+1)
	buf, err := io.ReadAll(lr)
	if err != nil {
		return nil, false, err
	}
	if int64(len(buf)) > limit {
		return buf[:limit], true, nil
	}
	return buf, false, nil
}
```


- Invariant `INV-13-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 13 (error tolerance = 0.00%, checksum seed = `0x0515`).
- Invariant `INV-13-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 13 (error tolerance = 0.00%, checksum seed = `0x0516`).
- Invariant `INV-13-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 13 (error tolerance = 0.00%, checksum seed = `0x0517`).
- Invariant `INV-13-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 13 (error tolerance = 0.00%, checksum seed = `0x0518`).
- Invariant `INV-13-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 13 (error tolerance = 0.00%, checksum seed = `0x0519`).
- Invariant `INV-13-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 13 (error tolerance = 0.00%, checksum seed = `0x051A`).
- Invariant `INV-13-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 13 (error tolerance = 0.00%, checksum seed = `0x051B`).
- Invariant `INV-13-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 13 (error tolerance = 0.00%, checksum seed = `0x051C`).
- Invariant `INV-13-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 13 (error tolerance = 0.00%, checksum seed = `0x051D`).
- Invariant `INV-13-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 13 (error tolerance = 0.00%, checksum seed = `0x051E`).
- Invariant `INV-13-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 13 (error tolerance = 0.00%, checksum seed = `0x051F`).
- Invariant `INV-13-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 13 (error tolerance = 0.00%, checksum seed = `0x0520`).


## 14. Subsystem 14: Deterministic Pipeline Stage & Invariants

### 14.1 Ingestion & Memory Guarantees

Stage 14 enforces strict bounded-memory ingestion with backpressure threshold 3584 KiB and checksum verification tag `S1_SECTION_14_FACT_TOKEN_1518`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=7 parallel workers), per-host token buckets enforce a minimum inter-request delay of 700 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 14.2 Structural Fidelity & Cross-References

Sub-stage 14.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 13](#section-13) and the [API Reference](/s1/api-reference#endpoint-14) as well as the [Structured Catalog](/s4/catalog?page=3).

#### 14.2.1 Telemetry & Token Economy

Sub-stage 14.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.84. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```sql
SELECT r.stratum, COUNT(*) AS runs, PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY r.latency_ms) AS p50_ms,
       AVG(r.content_f1) AS mean_f1
FROM edd_eval_runs r
JOIN edd_targets t ON t.target_id = r.target_id
WHERE r.dataset_split = 'dev_replay'
GROUP BY r.stratum
ORDER BY r.stratum ASC;
```


- Invariant `INV-14-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 14 (error tolerance = 0.00%, checksum seed = `0x0579`).
- Invariant `INV-14-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 14 (error tolerance = 0.00%, checksum seed = `0x057A`).
- Invariant `INV-14-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 14 (error tolerance = 0.00%, checksum seed = `0x057B`).
- Invariant `INV-14-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 14 (error tolerance = 0.00%, checksum seed = `0x057C`).
- Invariant `INV-14-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 14 (error tolerance = 0.00%, checksum seed = `0x057D`).
- Invariant `INV-14-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 14 (error tolerance = 0.00%, checksum seed = `0x057E`).
- Invariant `INV-14-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 14 (error tolerance = 0.00%, checksum seed = `0x057F`).
- Invariant `INV-14-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 14 (error tolerance = 0.00%, checksum seed = `0x0580`).
- Invariant `INV-14-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 14 (error tolerance = 0.00%, checksum seed = `0x0581`).
- Invariant `INV-14-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 14 (error tolerance = 0.00%, checksum seed = `0x0582`).
- Invariant `INV-14-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 14 (error tolerance = 0.00%, checksum seed = `0x0583`).
- Invariant `INV-14-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 14 (error tolerance = 0.00%, checksum seed = `0x0584`).


## 15. Subsystem 15: Deterministic Pipeline Stage & Invariants

### 15.1 Ingestion & Memory Guarantees

Stage 15 enforces strict bounded-memory ingestion with backpressure threshold 3840 KiB and checksum verification tag `S1_SECTION_15_FACT_TOKEN_1555`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=8 parallel workers), per-host token buckets enforce a minimum inter-request delay of 750 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 15.2 Structural Fidelity & Cross-References

Sub-stage 15.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 14](#section-14) and the [API Reference](/s1/api-reference#endpoint-15) as well as the [Structured Catalog](/s4/catalog?page=4).

#### 15.2.1 Telemetry & Token Economy

Sub-stage 15.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.72. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```bash
curl -sS -H 'Accept: text/markdown, text/html;q=0.9' \
  --max-time 15 --max-filesize 10485760 \
  http://127.0.0.1:18821/s1/negotiated-doc | wc -c
```


#### Table 5: Stage 15 Parameter & SLA Matrix

| Metric ID | Component | Budget (KiB) | Target p95 (ms) | Failure Mode | Verification Oracle |
| --- | --- | ---: | ---: | --- | --- |
| M-501 | HeaderNegotiator | 80 | 27 | fallback_html | content_type_check |
| M-502 | StreamGuard | 5120 | 70 | bounded_abort | byte_cap_check |
| M-503 | TableSerializer | 640 | 28 | cell_alignment | cell_f1_check |
| M-504 | CodeFenceKeeper | 320 | 14 | lang_loss | ast_fence_check |


- Invariant `INV-15-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 15 (error tolerance = 0.00%, checksum seed = `0x05DD`).
- Invariant `INV-15-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 15 (error tolerance = 0.00%, checksum seed = `0x05DE`).
- Invariant `INV-15-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 15 (error tolerance = 0.00%, checksum seed = `0x05DF`).
- Invariant `INV-15-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 15 (error tolerance = 0.00%, checksum seed = `0x05E0`).
- Invariant `INV-15-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 15 (error tolerance = 0.00%, checksum seed = `0x05E1`).
- Invariant `INV-15-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 15 (error tolerance = 0.00%, checksum seed = `0x05E2`).
- Invariant `INV-15-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 15 (error tolerance = 0.00%, checksum seed = `0x05E3`).
- Invariant `INV-15-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 15 (error tolerance = 0.00%, checksum seed = `0x05E4`).
- Invariant `INV-15-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 15 (error tolerance = 0.00%, checksum seed = `0x05E5`).
- Invariant `INV-15-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 15 (error tolerance = 0.00%, checksum seed = `0x05E6`).
- Invariant `INV-15-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 15 (error tolerance = 0.00%, checksum seed = `0x05E7`).
- Invariant `INV-15-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 15 (error tolerance = 0.00%, checksum seed = `0x05E8`).


## 16. Subsystem 16: Deterministic Pipeline Stage & Invariants

### 16.1 Ingestion & Memory Guarantees

Stage 16 enforces strict bounded-memory ingestion with backpressure threshold 4096 KiB and checksum verification tag `S1_SECTION_16_FACT_TOKEN_1592`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=1 parallel workers), per-host token buckets enforce a minimum inter-request delay of 800 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 16.2 Structural Fidelity & Cross-References

Sub-stage 16.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 15](#section-15) and the [API Reference](/s1/api-reference#endpoint-16) as well as the [Structured Catalog](/s4/catalog?page=1).

#### 16.2.1 Telemetry & Token Economy

Sub-stage 16.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.75. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```python
async def fetch_batch(urls: list[str], concurrency: int = 4) -> list[dict]:
    sem = asyncio.Semaphore(concurrency)
    async def _one(u: str) -> dict:
        async with sem:
            return {'url': u, 'status': 200, 'bytes': 4096}
    return await asyncio.gather(*(_one(u) for u in urls))
```


- Invariant `INV-16-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 16 (error tolerance = 0.00%, checksum seed = `0x0641`).
- Invariant `INV-16-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 16 (error tolerance = 0.00%, checksum seed = `0x0642`).
- Invariant `INV-16-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 16 (error tolerance = 0.00%, checksum seed = `0x0643`).
- Invariant `INV-16-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 16 (error tolerance = 0.00%, checksum seed = `0x0644`).
- Invariant `INV-16-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 16 (error tolerance = 0.00%, checksum seed = `0x0645`).
- Invariant `INV-16-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 16 (error tolerance = 0.00%, checksum seed = `0x0646`).
- Invariant `INV-16-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 16 (error tolerance = 0.00%, checksum seed = `0x0647`).
- Invariant `INV-16-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 16 (error tolerance = 0.00%, checksum seed = `0x0648`).
- Invariant `INV-16-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 16 (error tolerance = 0.00%, checksum seed = `0x0649`).
- Invariant `INV-16-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 16 (error tolerance = 0.00%, checksum seed = `0x064A`).
- Invariant `INV-16-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 16 (error tolerance = 0.00%, checksum seed = `0x064B`).
- Invariant `INV-16-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 16 (error tolerance = 0.00%, checksum seed = `0x064C`).


## 17. Subsystem 17: Deterministic Pipeline Stage & Invariants

### 17.1 Ingestion & Memory Guarantees

Stage 17 enforces strict bounded-memory ingestion with backpressure threshold 4352 KiB and checksum verification tag `S1_SECTION_17_FACT_TOKEN_1629`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=2 parallel workers), per-host token buckets enforce a minimum inter-request delay of 850 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 17.2 Structural Fidelity & Cross-References

Sub-stage 17.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 16](#section-16) and the [API Reference](/s1/api-reference#endpoint-17) as well as the [Structured Catalog](/s4/catalog?page=2).

#### 17.2.1 Telemetry & Token Economy

Sub-stage 17.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.78. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```typescript
export interface ExtractionVerdict {
  readonly status: 'ok' | 'partial' | 'blocked';
  readonly reason?: string;
  readonly coverageRatio: number;
  readonly tokenCount: number;
}
export function isSilentTruncation(actual: number, expected: number): boolean {
  return expected > 0 && actual / expected < 0.85;
}
```


- Invariant `INV-17-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 17 (error tolerance = 0.00%, checksum seed = `0x06A5`).
- Invariant `INV-17-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 17 (error tolerance = 0.00%, checksum seed = `0x06A6`).
- Invariant `INV-17-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 17 (error tolerance = 0.00%, checksum seed = `0x06A7`).
- Invariant `INV-17-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 17 (error tolerance = 0.00%, checksum seed = `0x06A8`).
- Invariant `INV-17-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 17 (error tolerance = 0.00%, checksum seed = `0x06A9`).
- Invariant `INV-17-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 17 (error tolerance = 0.00%, checksum seed = `0x06AA`).
- Invariant `INV-17-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 17 (error tolerance = 0.00%, checksum seed = `0x06AB`).
- Invariant `INV-17-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 17 (error tolerance = 0.00%, checksum seed = `0x06AC`).
- Invariant `INV-17-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 17 (error tolerance = 0.00%, checksum seed = `0x06AD`).
- Invariant `INV-17-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 17 (error tolerance = 0.00%, checksum seed = `0x06AE`).
- Invariant `INV-17-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 17 (error tolerance = 0.00%, checksum seed = `0x06AF`).
- Invariant `INV-17-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 17 (error tolerance = 0.00%, checksum seed = `0x06B0`).


## 18. Subsystem 18: Deterministic Pipeline Stage & Invariants

### 18.1 Ingestion & Memory Guarantees

Stage 18 enforces strict bounded-memory ingestion with backpressure threshold 4608 KiB and checksum verification tag `S1_SECTION_18_FACT_TOKEN_1666`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=3 parallel workers), per-host token buckets enforce a minimum inter-request delay of 900 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 18.2 Structural Fidelity & Cross-References

Sub-stage 18.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 17](#section-17) and the [API Reference](/s1/api-reference#endpoint-18) as well as the [Structured Catalog](/s4/catalog?page=3).

#### 18.2.1 Telemetry & Token Economy

Sub-stage 18.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.81. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```go
func StreamBounded(r io.Reader, limit int64) ([]byte, bool, error) {
	lr := io.LimitReader(r, limit+1)
	buf, err := io.ReadAll(lr)
	if err != nil {
		return nil, false, err
	}
	if int64(len(buf)) > limit {
		return buf[:limit], true, nil
	}
	return buf, false, nil
}
```


#### Table 6: Stage 18 Parameter & SLA Matrix

| Metric ID | Component | Budget (KiB) | Target p95 (ms) | Failure Mode | Verification Oracle |
| --- | --- | ---: | ---: | --- | --- |
| M-601 | HeaderNegotiator | 96 | 30 | fallback_html | content_type_check |
| M-602 | StreamGuard | 6144 | 75 | bounded_abort | byte_cap_check |
| M-603 | TableSerializer | 768 | 30 | cell_alignment | cell_f1_check |
| M-604 | CodeFenceKeeper | 384 | 15 | lang_loss | ast_fence_check |


- Invariant `INV-18-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 18 (error tolerance = 0.00%, checksum seed = `0x0709`).
- Invariant `INV-18-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 18 (error tolerance = 0.00%, checksum seed = `0x070A`).
- Invariant `INV-18-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 18 (error tolerance = 0.00%, checksum seed = `0x070B`).
- Invariant `INV-18-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 18 (error tolerance = 0.00%, checksum seed = `0x070C`).
- Invariant `INV-18-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 18 (error tolerance = 0.00%, checksum seed = `0x070D`).
- Invariant `INV-18-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 18 (error tolerance = 0.00%, checksum seed = `0x070E`).
- Invariant `INV-18-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 18 (error tolerance = 0.00%, checksum seed = `0x070F`).
- Invariant `INV-18-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 18 (error tolerance = 0.00%, checksum seed = `0x0710`).
- Invariant `INV-18-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 18 (error tolerance = 0.00%, checksum seed = `0x0711`).
- Invariant `INV-18-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 18 (error tolerance = 0.00%, checksum seed = `0x0712`).
- Invariant `INV-18-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 18 (error tolerance = 0.00%, checksum seed = `0x0713`).
- Invariant `INV-18-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 18 (error tolerance = 0.00%, checksum seed = `0x0714`).


## 19. Subsystem 19: Deterministic Pipeline Stage & Invariants

### 19.1 Ingestion & Memory Guarantees

Stage 19 enforces strict bounded-memory ingestion with backpressure threshold 4864 KiB and checksum verification tag `S1_SECTION_19_FACT_TOKEN_1703`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=4 parallel workers), per-host token buckets enforce a minimum inter-request delay of 950 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 19.2 Structural Fidelity & Cross-References

Sub-stage 19.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 18](#section-18) and the [API Reference](/s1/api-reference#endpoint-19) as well as the [Structured Catalog](/s4/catalog?page=4).

#### 19.2.1 Telemetry & Token Economy

Sub-stage 19.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.84. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```sql
SELECT r.stratum, COUNT(*) AS runs, PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY r.latency_ms) AS p50_ms,
       AVG(r.content_f1) AS mean_f1
FROM edd_eval_runs r
JOIN edd_targets t ON t.target_id = r.target_id
WHERE r.dataset_split = 'dev_replay'
GROUP BY r.stratum
ORDER BY r.stratum ASC;
```


- Invariant `INV-19-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 19 (error tolerance = 0.00%, checksum seed = `0x076D`).
- Invariant `INV-19-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 19 (error tolerance = 0.00%, checksum seed = `0x076E`).
- Invariant `INV-19-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 19 (error tolerance = 0.00%, checksum seed = `0x076F`).
- Invariant `INV-19-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 19 (error tolerance = 0.00%, checksum seed = `0x0770`).
- Invariant `INV-19-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 19 (error tolerance = 0.00%, checksum seed = `0x0771`).
- Invariant `INV-19-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 19 (error tolerance = 0.00%, checksum seed = `0x0772`).
- Invariant `INV-19-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 19 (error tolerance = 0.00%, checksum seed = `0x0773`).
- Invariant `INV-19-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 19 (error tolerance = 0.00%, checksum seed = `0x0774`).
- Invariant `INV-19-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 19 (error tolerance = 0.00%, checksum seed = `0x0775`).
- Invariant `INV-19-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 19 (error tolerance = 0.00%, checksum seed = `0x0776`).
- Invariant `INV-19-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 19 (error tolerance = 0.00%, checksum seed = `0x0777`).
- Invariant `INV-19-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 19 (error tolerance = 0.00%, checksum seed = `0x0778`).


## 20. Subsystem 20: Deterministic Pipeline Stage & Invariants

### 20.1 Ingestion & Memory Guarantees

Stage 20 enforces strict bounded-memory ingestion with backpressure threshold 5120 KiB and checksum verification tag `S1_SECTION_20_FACT_TOKEN_1740`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=5 parallel workers), per-host token buckets enforce a minimum inter-request delay of 1000 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 20.2 Structural Fidelity & Cross-References

Sub-stage 20.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 19](#section-19) and the [API Reference](/s1/api-reference#endpoint-20) as well as the [Structured Catalog](/s4/catalog?page=1).

#### 20.2.1 Telemetry & Token Economy

Sub-stage 20.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.72. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```bash
curl -sS -H 'Accept: text/markdown, text/html;q=0.9' \
  --max-time 15 --max-filesize 10485760 \
  http://127.0.0.1:18821/s1/negotiated-doc | wc -c
```


- Invariant `INV-20-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 20 (error tolerance = 0.00%, checksum seed = `0x07D1`).
- Invariant `INV-20-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 20 (error tolerance = 0.00%, checksum seed = `0x07D2`).
- Invariant `INV-20-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 20 (error tolerance = 0.00%, checksum seed = `0x07D3`).
- Invariant `INV-20-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 20 (error tolerance = 0.00%, checksum seed = `0x07D4`).
- Invariant `INV-20-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 20 (error tolerance = 0.00%, checksum seed = `0x07D5`).
- Invariant `INV-20-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 20 (error tolerance = 0.00%, checksum seed = `0x07D6`).
- Invariant `INV-20-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 20 (error tolerance = 0.00%, checksum seed = `0x07D7`).
- Invariant `INV-20-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 20 (error tolerance = 0.00%, checksum seed = `0x07D8`).
- Invariant `INV-20-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 20 (error tolerance = 0.00%, checksum seed = `0x07D9`).
- Invariant `INV-20-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 20 (error tolerance = 0.00%, checksum seed = `0x07DA`).
- Invariant `INV-20-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 20 (error tolerance = 0.00%, checksum seed = `0x07DB`).
- Invariant `INV-20-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 20 (error tolerance = 0.00%, checksum seed = `0x07DC`).


## 21. Subsystem 21: Deterministic Pipeline Stage & Invariants

### 21.1 Ingestion & Memory Guarantees

Stage 21 enforces strict bounded-memory ingestion with backpressure threshold 5376 KiB and checksum verification tag `S1_SECTION_21_FACT_TOKEN_1777`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=6 parallel workers), per-host token buckets enforce a minimum inter-request delay of 1050 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 21.2 Structural Fidelity & Cross-References

Sub-stage 21.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 20](#section-20) and the [API Reference](/s1/api-reference#endpoint-21) as well as the [Structured Catalog](/s4/catalog?page=2).

#### 21.2.1 Telemetry & Token Economy

Sub-stage 21.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.75. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```python
async def fetch_batch(urls: list[str], concurrency: int = 4) -> list[dict]:
    sem = asyncio.Semaphore(concurrency)
    async def _one(u: str) -> dict:
        async with sem:
            return {'url': u, 'status': 200, 'bytes': 4096}
    return await asyncio.gather(*(_one(u) for u in urls))
```


#### Table 7: Stage 21 Parameter & SLA Matrix

| Metric ID | Component | Budget (KiB) | Target p95 (ms) | Failure Mode | Verification Oracle |
| --- | --- | ---: | ---: | --- | --- |
| M-701 | HeaderNegotiator | 112 | 33 | fallback_html | content_type_check |
| M-702 | StreamGuard | 7168 | 80 | bounded_abort | byte_cap_check |
| M-703 | TableSerializer | 896 | 32 | cell_alignment | cell_f1_check |
| M-704 | CodeFenceKeeper | 448 | 16 | lang_loss | ast_fence_check |


- Invariant `INV-21-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 21 (error tolerance = 0.00%, checksum seed = `0x0835`).
- Invariant `INV-21-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 21 (error tolerance = 0.00%, checksum seed = `0x0836`).
- Invariant `INV-21-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 21 (error tolerance = 0.00%, checksum seed = `0x0837`).
- Invariant `INV-21-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 21 (error tolerance = 0.00%, checksum seed = `0x0838`).
- Invariant `INV-21-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 21 (error tolerance = 0.00%, checksum seed = `0x0839`).
- Invariant `INV-21-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 21 (error tolerance = 0.00%, checksum seed = `0x083A`).
- Invariant `INV-21-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 21 (error tolerance = 0.00%, checksum seed = `0x083B`).
- Invariant `INV-21-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 21 (error tolerance = 0.00%, checksum seed = `0x083C`).
- Invariant `INV-21-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 21 (error tolerance = 0.00%, checksum seed = `0x083D`).
- Invariant `INV-21-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 21 (error tolerance = 0.00%, checksum seed = `0x083E`).
- Invariant `INV-21-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 21 (error tolerance = 0.00%, checksum seed = `0x083F`).
- Invariant `INV-21-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 21 (error tolerance = 0.00%, checksum seed = `0x0840`).


## 22. Subsystem 22: Deterministic Pipeline Stage & Invariants

### 22.1 Ingestion & Memory Guarantees

Stage 22 enforces strict bounded-memory ingestion with backpressure threshold 5632 KiB and checksum verification tag `S1_SECTION_22_FACT_TOKEN_1814`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=7 parallel workers), per-host token buckets enforce a minimum inter-request delay of 1100 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 22.2 Structural Fidelity & Cross-References

Sub-stage 22.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 21](#section-21) and the [API Reference](/s1/api-reference#endpoint-22) as well as the [Structured Catalog](/s4/catalog?page=3).

#### 22.2.1 Telemetry & Token Economy

Sub-stage 22.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.78. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```typescript
export interface ExtractionVerdict {
  readonly status: 'ok' | 'partial' | 'blocked';
  readonly reason?: string;
  readonly coverageRatio: number;
  readonly tokenCount: number;
}
export function isSilentTruncation(actual: number, expected: number): boolean {
  return expected > 0 && actual / expected < 0.85;
}
```


- Invariant `INV-22-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 22 (error tolerance = 0.00%, checksum seed = `0x0899`).
- Invariant `INV-22-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 22 (error tolerance = 0.00%, checksum seed = `0x089A`).
- Invariant `INV-22-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 22 (error tolerance = 0.00%, checksum seed = `0x089B`).
- Invariant `INV-22-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 22 (error tolerance = 0.00%, checksum seed = `0x089C`).
- Invariant `INV-22-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 22 (error tolerance = 0.00%, checksum seed = `0x089D`).
- Invariant `INV-22-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 22 (error tolerance = 0.00%, checksum seed = `0x089E`).
- Invariant `INV-22-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 22 (error tolerance = 0.00%, checksum seed = `0x089F`).
- Invariant `INV-22-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 22 (error tolerance = 0.00%, checksum seed = `0x08A0`).
- Invariant `INV-22-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 22 (error tolerance = 0.00%, checksum seed = `0x08A1`).
- Invariant `INV-22-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 22 (error tolerance = 0.00%, checksum seed = `0x08A2`).
- Invariant `INV-22-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 22 (error tolerance = 0.00%, checksum seed = `0x08A3`).
- Invariant `INV-22-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 22 (error tolerance = 0.00%, checksum seed = `0x08A4`).


## 23. Subsystem 23: Deterministic Pipeline Stage & Invariants

### 23.1 Ingestion & Memory Guarantees

Stage 23 enforces strict bounded-memory ingestion with backpressure threshold 5888 KiB and checksum verification tag `S1_SECTION_23_FACT_TOKEN_1851`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=8 parallel workers), per-host token buckets enforce a minimum inter-request delay of 1150 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 23.2 Structural Fidelity & Cross-References

Sub-stage 23.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 22](#section-22) and the [API Reference](/s1/api-reference#endpoint-23) as well as the [Structured Catalog](/s4/catalog?page=4).

#### 23.2.1 Telemetry & Token Economy

Sub-stage 23.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.81. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```go
func StreamBounded(r io.Reader, limit int64) ([]byte, bool, error) {
	lr := io.LimitReader(r, limit+1)
	buf, err := io.ReadAll(lr)
	if err != nil {
		return nil, false, err
	}
	if int64(len(buf)) > limit {
		return buf[:limit], true, nil
	}
	return buf, false, nil
}
```


- Invariant `INV-23-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 23 (error tolerance = 0.00%, checksum seed = `0x08FD`).
- Invariant `INV-23-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 23 (error tolerance = 0.00%, checksum seed = `0x08FE`).
- Invariant `INV-23-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 23 (error tolerance = 0.00%, checksum seed = `0x08FF`).
- Invariant `INV-23-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 23 (error tolerance = 0.00%, checksum seed = `0x0900`).
- Invariant `INV-23-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 23 (error tolerance = 0.00%, checksum seed = `0x0901`).
- Invariant `INV-23-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 23 (error tolerance = 0.00%, checksum seed = `0x0902`).
- Invariant `INV-23-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 23 (error tolerance = 0.00%, checksum seed = `0x0903`).
- Invariant `INV-23-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 23 (error tolerance = 0.00%, checksum seed = `0x0904`).
- Invariant `INV-23-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 23 (error tolerance = 0.00%, checksum seed = `0x0905`).
- Invariant `INV-23-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 23 (error tolerance = 0.00%, checksum seed = `0x0906`).
- Invariant `INV-23-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 23 (error tolerance = 0.00%, checksum seed = `0x0907`).
- Invariant `INV-23-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 23 (error tolerance = 0.00%, checksum seed = `0x0908`).


## 24. Subsystem 24: Deterministic Pipeline Stage & Invariants

### 24.1 Ingestion & Memory Guarantees

Stage 24 enforces strict bounded-memory ingestion with backpressure threshold 6144 KiB and checksum verification tag `S1_SECTION_24_FACT_TOKEN_1888`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=1 parallel workers), per-host token buckets enforce a minimum inter-request delay of 1200 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 24.2 Structural Fidelity & Cross-References

Sub-stage 24.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 23](#section-23) and the [API Reference](/s1/api-reference#endpoint-24) as well as the [Structured Catalog](/s4/catalog?page=1).

#### 24.2.1 Telemetry & Token Economy

Sub-stage 24.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.84. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```sql
SELECT r.stratum, COUNT(*) AS runs, PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY r.latency_ms) AS p50_ms,
       AVG(r.content_f1) AS mean_f1
FROM edd_eval_runs r
JOIN edd_targets t ON t.target_id = r.target_id
WHERE r.dataset_split = 'dev_replay'
GROUP BY r.stratum
ORDER BY r.stratum ASC;
```


#### Table 8: Stage 24 Parameter & SLA Matrix

| Metric ID | Component | Budget (KiB) | Target p95 (ms) | Failure Mode | Verification Oracle |
| --- | --- | ---: | ---: | --- | --- |
| M-801 | HeaderNegotiator | 128 | 36 | fallback_html | content_type_check |
| M-802 | StreamGuard | 8192 | 85 | bounded_abort | byte_cap_check |
| M-803 | TableSerializer | 1024 | 34 | cell_alignment | cell_f1_check |
| M-804 | CodeFenceKeeper | 512 | 17 | lang_loss | ast_fence_check |


- Invariant `INV-24-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 24 (error tolerance = 0.00%, checksum seed = `0x0961`).
- Invariant `INV-24-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 24 (error tolerance = 0.00%, checksum seed = `0x0962`).
- Invariant `INV-24-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 24 (error tolerance = 0.00%, checksum seed = `0x0963`).
- Invariant `INV-24-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 24 (error tolerance = 0.00%, checksum seed = `0x0964`).
- Invariant `INV-24-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 24 (error tolerance = 0.00%, checksum seed = `0x0965`).
- Invariant `INV-24-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 24 (error tolerance = 0.00%, checksum seed = `0x0966`).
- Invariant `INV-24-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 24 (error tolerance = 0.00%, checksum seed = `0x0967`).
- Invariant `INV-24-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 24 (error tolerance = 0.00%, checksum seed = `0x0968`).
- Invariant `INV-24-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 24 (error tolerance = 0.00%, checksum seed = `0x0969`).
- Invariant `INV-24-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 24 (error tolerance = 0.00%, checksum seed = `0x096A`).
- Invariant `INV-24-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 24 (error tolerance = 0.00%, checksum seed = `0x096B`).
- Invariant `INV-24-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 24 (error tolerance = 0.00%, checksum seed = `0x096C`).


## 25. Subsystem 25: Deterministic Pipeline Stage & Invariants

### 25.1 Ingestion & Memory Guarantees

Stage 25 enforces strict bounded-memory ingestion with backpressure threshold 6400 KiB and checksum verification tag `S1_SECTION_25_FACT_TOKEN_1925`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=2 parallel workers), per-host token buckets enforce a minimum inter-request delay of 1250 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 25.2 Structural Fidelity & Cross-References

Sub-stage 25.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 24](#section-24) and the [API Reference](/s1/api-reference#endpoint-25) as well as the [Structured Catalog](/s4/catalog?page=2).

#### 25.2.1 Telemetry & Token Economy

Sub-stage 25.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.72. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```bash
curl -sS -H 'Accept: text/markdown, text/html;q=0.9' \
  --max-time 15 --max-filesize 10485760 \
  http://127.0.0.1:18821/s1/negotiated-doc | wc -c
```


- Invariant `INV-25-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 25 (error tolerance = 0.00%, checksum seed = `0x09C5`).
- Invariant `INV-25-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 25 (error tolerance = 0.00%, checksum seed = `0x09C6`).
- Invariant `INV-25-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 25 (error tolerance = 0.00%, checksum seed = `0x09C7`).
- Invariant `INV-25-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 25 (error tolerance = 0.00%, checksum seed = `0x09C8`).
- Invariant `INV-25-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 25 (error tolerance = 0.00%, checksum seed = `0x09C9`).
- Invariant `INV-25-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 25 (error tolerance = 0.00%, checksum seed = `0x09CA`).
- Invariant `INV-25-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 25 (error tolerance = 0.00%, checksum seed = `0x09CB`).
- Invariant `INV-25-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 25 (error tolerance = 0.00%, checksum seed = `0x09CC`).
- Invariant `INV-25-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 25 (error tolerance = 0.00%, checksum seed = `0x09CD`).
- Invariant `INV-25-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 25 (error tolerance = 0.00%, checksum seed = `0x09CE`).
- Invariant `INV-25-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 25 (error tolerance = 0.00%, checksum seed = `0x09CF`).
- Invariant `INV-25-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 25 (error tolerance = 0.00%, checksum seed = `0x09D0`).


## 26. Subsystem 26: Deterministic Pipeline Stage & Invariants

### 26.1 Ingestion & Memory Guarantees

Stage 26 enforces strict bounded-memory ingestion with backpressure threshold 6656 KiB and checksum verification tag `S1_SECTION_26_FACT_TOKEN_1962`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=3 parallel workers), per-host token buckets enforce a minimum inter-request delay of 1300 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 26.2 Structural Fidelity & Cross-References

Sub-stage 26.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 25](#section-25) and the [API Reference](/s1/api-reference#endpoint-26) as well as the [Structured Catalog](/s4/catalog?page=3).

#### 26.2.1 Telemetry & Token Economy

Sub-stage 26.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.75. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```python
async def fetch_batch(urls: list[str], concurrency: int = 4) -> list[dict]:
    sem = asyncio.Semaphore(concurrency)
    async def _one(u: str) -> dict:
        async with sem:
            return {'url': u, 'status': 200, 'bytes': 4096}
    return await asyncio.gather(*(_one(u) for u in urls))
```


- Invariant `INV-26-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 26 (error tolerance = 0.00%, checksum seed = `0x0A29`).
- Invariant `INV-26-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 26 (error tolerance = 0.00%, checksum seed = `0x0A2A`).
- Invariant `INV-26-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 26 (error tolerance = 0.00%, checksum seed = `0x0A2B`).
- Invariant `INV-26-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 26 (error tolerance = 0.00%, checksum seed = `0x0A2C`).
- Invariant `INV-26-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 26 (error tolerance = 0.00%, checksum seed = `0x0A2D`).
- Invariant `INV-26-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 26 (error tolerance = 0.00%, checksum seed = `0x0A2E`).
- Invariant `INV-26-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 26 (error tolerance = 0.00%, checksum seed = `0x0A2F`).
- Invariant `INV-26-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 26 (error tolerance = 0.00%, checksum seed = `0x0A30`).
- Invariant `INV-26-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 26 (error tolerance = 0.00%, checksum seed = `0x0A31`).
- Invariant `INV-26-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 26 (error tolerance = 0.00%, checksum seed = `0x0A32`).
- Invariant `INV-26-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 26 (error tolerance = 0.00%, checksum seed = `0x0A33`).
- Invariant `INV-26-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 26 (error tolerance = 0.00%, checksum seed = `0x0A34`).


## 27. Subsystem 27: Deterministic Pipeline Stage & Invariants

### 27.1 Ingestion & Memory Guarantees

Stage 27 enforces strict bounded-memory ingestion with backpressure threshold 6912 KiB and checksum verification tag `S1_SECTION_27_FACT_TOKEN_1999`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=4 parallel workers), per-host token buckets enforce a minimum inter-request delay of 1350 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 27.2 Structural Fidelity & Cross-References

Sub-stage 27.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 26](#section-26) and the [API Reference](/s1/api-reference#endpoint-27) as well as the [Structured Catalog](/s4/catalog?page=4).

#### 27.2.1 Telemetry & Token Economy

Sub-stage 27.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.78. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```typescript
export interface ExtractionVerdict {
  readonly status: 'ok' | 'partial' | 'blocked';
  readonly reason?: string;
  readonly coverageRatio: number;
  readonly tokenCount: number;
}
export function isSilentTruncation(actual: number, expected: number): boolean {
  return expected > 0 && actual / expected < 0.85;
}
```


#### Table 9: Stage 27 Parameter & SLA Matrix

| Metric ID | Component | Budget (KiB) | Target p95 (ms) | Failure Mode | Verification Oracle |
| --- | --- | ---: | ---: | --- | --- |
| M-901 | HeaderNegotiator | 144 | 39 | fallback_html | content_type_check |
| M-902 | StreamGuard | 9216 | 90 | bounded_abort | byte_cap_check |
| M-903 | TableSerializer | 1152 | 36 | cell_alignment | cell_f1_check |
| M-904 | CodeFenceKeeper | 576 | 18 | lang_loss | ast_fence_check |


- Invariant `INV-27-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 27 (error tolerance = 0.00%, checksum seed = `0x0A8D`).
- Invariant `INV-27-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 27 (error tolerance = 0.00%, checksum seed = `0x0A8E`).
- Invariant `INV-27-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 27 (error tolerance = 0.00%, checksum seed = `0x0A8F`).
- Invariant `INV-27-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 27 (error tolerance = 0.00%, checksum seed = `0x0A90`).
- Invariant `INV-27-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 27 (error tolerance = 0.00%, checksum seed = `0x0A91`).
- Invariant `INV-27-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 27 (error tolerance = 0.00%, checksum seed = `0x0A92`).
- Invariant `INV-27-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 27 (error tolerance = 0.00%, checksum seed = `0x0A93`).
- Invariant `INV-27-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 27 (error tolerance = 0.00%, checksum seed = `0x0A94`).
- Invariant `INV-27-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 27 (error tolerance = 0.00%, checksum seed = `0x0A95`).
- Invariant `INV-27-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 27 (error tolerance = 0.00%, checksum seed = `0x0A96`).
- Invariant `INV-27-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 27 (error tolerance = 0.00%, checksum seed = `0x0A97`).
- Invariant `INV-27-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 27 (error tolerance = 0.00%, checksum seed = `0x0A98`).


## 28. Subsystem 28: Deterministic Pipeline Stage & Invariants

### 28.1 Ingestion & Memory Guarantees

Stage 28 enforces strict bounded-memory ingestion with backpressure threshold 7168 KiB and checksum verification tag `S1_SECTION_28_FACT_TOKEN_2036`. When content negotiation yields `text/markdown`, the parser bypasses DOM layout entirely and emits canonical CommonMark blocks while preserving fenced code blocks, inline links, and multi-column tables without collapsing whitespace inside `<pre>` blocks. Under high concurrency (N=5 parallel workers), per-host token buckets enforce a minimum inter-request delay of 1400 ms to prevent origin saturation and respect `Retry-After` directives from upstream proxies and CDN edges.

### 28.2 Structural Fidelity & Cross-References

Sub-stage 28.1 validates character encoding invariants and structural retention. Every extracted heading hierarchy (H1 through H4) is compared against reference DOM outlines; missing tail sections trigger an immediate `silent_truncation` flag rather than returning a misleading `ok` status. Cross-references link directly to [Subsystem 27](#section-27) and the [API Reference](/s1/api-reference#endpoint-28) as well as the [Structured Catalog](/s4/catalog?page=1).

#### 28.2.1 Telemetry & Token Economy

Sub-stage 28.2 audits token efficiency across single-turn and multi-turn coding agent trajectories. Redundant navigation chrome, cookie banners, and invisible ARIA traps are stripped before serialization so the useful-information-per-token ratio remains above the target floor of 0.81. Diagnostic telemetry records raw wire bytes, decoded UTF-8 length, structural node counts, and wall-clock latency percentiles (p50, p95, IQR).

```go
func StreamBounded(r io.Reader, limit int64) ([]byte, bool, error) {
	lr := io.LimitReader(r, limit+1)
	buf, err := io.ReadAll(lr)
	if err != nil {
		return nil, false, err
	}
	if int64(len(buf)) > limit {
		return buf[:limit], true, nil
	}
	return buf, false, nil
}
```


- Invariant `INV-28-01`: buffer slice window 64 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 28 (error tolerance = 0.00%, checksum seed = `0x0AF1`).
- Invariant `INV-28-02`: buffer slice window 128 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 28 (error tolerance = 0.00%, checksum seed = `0x0AF2`).
- Invariant `INV-28-03`: buffer slice window 192 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 28 (error tolerance = 0.00%, checksum seed = `0x0AF3`).
- Invariant `INV-28-04`: buffer slice window 256 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 28 (error tolerance = 0.00%, checksum seed = `0x0AF4`).
- Invariant `INV-28-05`: buffer slice window 320 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 28 (error tolerance = 0.00%, checksum seed = `0x0AF5`).
- Invariant `INV-28-06`: buffer slice window 384 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 28 (error tolerance = 0.00%, checksum seed = `0x0AF6`).
- Invariant `INV-28-07`: buffer slice window 448 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 28 (error tolerance = 0.00%, checksum seed = `0x0AF7`).
- Invariant `INV-28-08`: buffer slice window 512 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 28 (error tolerance = 0.00%, checksum seed = `0x0AF8`).
- Invariant `INV-28-09`: buffer slice window 576 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 28 (error tolerance = 0.00%, checksum seed = `0x0AF9`).
- Invariant `INV-28-10`: buffer slice window 640 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 28 (error tolerance = 0.00%, checksum seed = `0x0AFA`).
- Invariant `INV-28-11`: buffer slice window 704 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 28 (error tolerance = 0.00%, checksum seed = `0x0AFB`).
- Invariant `INV-28-12`: buffer slice window 768 bytes must preserve UTF-8 grapheme boundaries, inline code spans, and link href fidelity for stage 28 (error tolerance = 0.00%, checksum seed = `0x0AFC`).


## 29. Final Compliance Appendix & End-of-Document Sentinel

Any extractor that silently drops bytes beyond 32 KB, 50 KB, or 100 KB will omit this final section. Verified end anchor: `S1_LARGE_DOC_TAIL_SENTINEL_99417`.
