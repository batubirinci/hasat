import { describe, expect, it } from "vitest";
import { chunkDocument, extractSections, findSection, fitDocumentRow } from "../src/budget";

function buildLargeMarkdownDoc(sectionCount = 30): string {
  const parts: string[] = ["# System Architecture Reference\n\nIntro overview for large technical documentation.\n\n"];
  for (let i = 1; i <= sectionCount; i++) {
    parts.push(`## Section ${i}: Subsystem Module ${i}\n\n`);
    parts.push(`Paragraph describing subsystem ${i} behavior, invariants, retry semantics, and performance guarantees. `.repeat(18) + "\n\n");
    parts.push("```ts\n");
    parts.push(`// # Not a heading inside fenced code block ${i}\n`);
    parts.push(`export function handler${i}(input: string): number {\n  return input.length + ${i};\n}\n`);
    parts.push("```\n\n");
    parts.push(`### Section ${i} Notes\n\n`);
    parts.push(`Detailed operational note for module ${i} with edge-case coverage and metrics. `.repeat(15) + "\n\n");
  }
  return parts.join("");
}

describe("budget lossless section-indexed chunking (H_5)", () => {
  it("extracts headings while ignoring # comments inside fenced code blocks", () => {
    const md = [
      "# Top Title",
      "Intro",
      "```python",
      "# fake heading in code",
      "## another fake heading",
      "```",
      "## Real Section A",
      "Body A",
      "### Sub A1",
      "Body A1",
      "## Real Section B",
      "Body B",
    ].join("\n");
    const secs = extractSections(md);
    expect(secs.map((s) => [s.level, s.heading])).toEqual([
      [1, "Top Title"],
      [2, "Real Section A"],
      [3, "Sub A1"],
      [2, "Real Section B"],
    ]);
    // Parent section spans through its children up to the next sibling heading
    const secA = findSection(secs, "real section a")!;
    expect(md.slice(secA.start, secA.end)).toContain("Body A1");
    expect(md.slice(secA.start, secA.end)).not.toContain("Real Section B");
  });

  it("never collapses a >100 KB document to a 209-char stub and reconstructs byte-for-byte via next_cursor", () => {
    const doc = buildLargeMarkdownDoc(45);
    expect(doc.length).toBeGreaterThan(120_000);

    const first = chunkDocument(doc, { maxChars: 20_000 });
    expect(first.status).toBe("partial");
    expect(first.truncated).toBe(true);
    expect(first.total_chars).toBe(doc.length);
    expect(first.returned_range[0]).toBe(0);
    expect(first.returned_range[1]).toBeGreaterThan(10_000);
    expect(first.returned_range[1]).toBeLessThanOrEqual(20_000);
    expect(first.next_cursor).toBe(first.returned_range[1]);
    expect(first.sections.length).toBeGreaterThan(0);
    expect(first.useful_ratio).toBeGreaterThanOrEqual(0.85);

    // Lossless pagination walk: reassembling all chunks yields the exact original document
    let reconstructed = "";
    let cursor: number | undefined = 0;
    let guard = 0;
    while (cursor !== undefined && guard++ < 50) {
      const ch = chunkDocument(doc, { maxChars: 20_000, cursor });
      expect(ch.returned_range[0]).toBe(cursor);
      expect(ch.returned_range[1]).toBeGreaterThan(ch.returned_range[0]);
      reconstructed += ch.content;
      if (ch.next_cursor === null) {
        expect(ch.status).toBe("ok");
        expect(ch.truncated).toBe(false);
        cursor = undefined;
      } else {
        expect(ch.status).toBe("partial");
        expect(ch.truncated).toBe(true);
        cursor = ch.next_cursor;
      }
    }
    expect(reconstructed).toBe(doc);
  });

  it("never splits inside a fenced code block when the fence fits within maxChars", () => {
    const prefix = "Intro paragraph text. ".repeat(40) + "\n\n";
    const fence = "```json\n" + Array.from({ length: 20 }, (_, i) => `  "key_${i}": "value_${i}"`).join(",\n") + "\n```\n\n";
    const suffix = "Trailing notes. ".repeat(40);
    const doc = prefix + fence + suffix;
    // Choose maxChars so hardEnd lands strictly in the middle of the fenced block
    const maxChars = prefix.length + Math.floor(fence.length / 2);
    const ch1 = chunkDocument(doc, { maxChars });
    expect(ch1.status).toBe("partial");
    expect(ch1.content).not.toContain("```json");
    expect(ch1.next_cursor).toBe(prefix.length);

    const ch2 = chunkDocument(doc, { maxChars: 2000, cursor: ch1.next_cursor! });
    expect(ch2.content).toContain("```json");
    expect(ch2.content).toContain('"key_19"');
    expect(ch1.content + ch2.content).toBe(doc);
  });

  it("handles headerless 150 KB single-block docs cleanly on paragraph/line boundaries (H_5 Counterexample #2)", () => {
    const lines = Array.from({ length: 2500 }, (_, i) => `2026-12-09T00:00:${String(i % 60).padStart(2, "0")}Z [INFO] worker-${i % 8} processed payload=${"a".repeat(25)} id=${i}`);
    const doc = lines.join("\n") + "\n";
    expect(doc.length).toBeGreaterThan(150_000);

    const ch1 = chunkDocument(doc, { maxChars: 20_000 });
    expect(ch1.sections).toEqual([]);
    expect(ch1.status).toBe("partial");
    expect(ch1.truncated).toBe(true);
    expect(ch1.content.endsWith("\n")).toBe(true); // split cleanly at line boundary
    expect(ch1.useful_ratio).toBeGreaterThanOrEqual(0.85);

    // Full lossless reconstruction
    let rebuilt = "";
    let cursor: number | null = 0;
    while (cursor !== null) {
      const ch = chunkDocument(doc, { maxChars: 20_000, cursor });
      rebuilt += ch.content;
      cursor = ch.next_cursor;
    }
    expect(rebuilt).toBe(doc);
  });

  it("supports section queries (exact, prefix, substring) and reports missing sections honestly with outline", () => {
    const doc = buildLargeMarkdownDoc(12);
    const hit = chunkDocument(doc, { section: "Section 7", maxChars: 20_000 });
    expect(hit.status).toBe("ok");
    expect(hit.truncated).toBe(false);
    expect(hit.matched_section?.heading).toBe("Section 7: Subsystem Module 7");
    expect(hit.content).toContain("export function handler7");
    expect(hit.content).not.toContain("Section 8: Subsystem Module 8");

    const miss = chunkDocument(doc, { section: "Nonexistent Heading" });
    expect(miss.status).toBe("partial");
    expect(miss.section_not_found).toBe(true);
    expect(miss.sections.length).toBeGreaterThan(0);
  });

  it("fitDocumentRow replaces 209-char row_cut collapse with high-density lossless chunking", () => {
    const doc = buildLargeMarkdownDoc(15); // ~40+ KB
    const row = { _url: "https://example.test/doc", title: "Big Doc", text: doc };
    const fitted = fitDocumentRow(row, { maxResponseChars: 24_000 });
    expect(fitted).not.toBeNull();
    expect(fitted!.column).toBe("text");
    expect((fitted!.row.text as string).length).toBeGreaterThan(15_000);
    expect(fitted!.chunk.status).toBe("partial");
    expect(fitted!.chunk.truncated).toBe(true);
    expect(fitted!.chunk.next_cursor).toBeGreaterThan(15_000);
    expect(fitted!.chunk.useful_ratio).toBeGreaterThanOrEqual(0.85);
    expect(JSON.stringify(fitted!.row).length).toBeLessThanOrEqual(24_000);
  });

  it("achieves useful_ratio >= 0.75 on static ~4 KB documents", () => {
    const staticDoc = "# Static Docs\n\n## Overview\n\n" + "Hasat extracts structured Markdown cleanly without boilerplate. ".repeat(60);
    const ch = chunkDocument(staticDoc);
    expect(ch.status).toBe("ok");
    expect(ch.truncated).toBe(false);
    expect(ch.next_cursor).toBeNull();
    expect(ch.useful_ratio).toBeGreaterThanOrEqual(0.75);
  });

  it("Dal-4 Edge #1: chunks a >500 KB llms.txt / Markdown payload losslessly with zero silent truncation", () => {
    const sections: string[] = ["# Large Platform Docs Index\n\nOverview of API and SDK guides.\n\n"];
    for (let s = 1; s <= 40; s++) {
      sections.push(`## Category ${s}: Service APIs\n\n`);
      for (let i = 1; i <= 140; i++) {
        sections.push(`- [Guide ${s}.${i} — "Auth & Tokens"](https://docs.example.test/c${s}/guide-${i}.md): Reference for endpoint ${s}_${i}.\n`);
      }
      sections.push("\n");
    }
    const payload = sections.join("");
    expect(payload.length).toBeGreaterThan(500_000);

    // 1. Direct chunkDocument check
    const first = chunkDocument(payload, { maxChars: 20_000 });
    expect(first.status).toBe("partial");
    expect(first.truncated).toBe(true);
    expect(first.total_chars).toBe(payload.length);
    expect(first.returned_range[0]).toBe(0);
    expect(first.returned_range[1]).toBeGreaterThan(10_000);
    expect(first.next_cursor).toBe(first.returned_range[1]);
    expect(first.sections.length).toBeGreaterThan(0);

    // Full cursor pagination reconstructs the exact 500+ KB payload byte-for-byte
    let rebuilt = "";
    let cursor: number | null = 0;
    let hops = 0;
    while (cursor !== null && hops++ < 100) {
      const ch = chunkDocument(payload, { maxChars: 20_000, cursor });
      rebuilt += ch.content;
      if (ch.next_cursor === null) {
        expect(ch.status).toBe("ok");
        expect(ch.truncated).toBe(false);
      } else {
        expect(ch.status).toBe("partial");
        expect(ch.truncated).toBe(true);
      }
      cursor = ch.next_cursor;
    }
    expect(rebuilt).toBe(payload);

    // 2. fitDocumentRow accounts for dense newline/quote JSON escaping and stays within maxResponseChars
    const row = { _url: "https://docs.example.test/llms.txt", _status: "ok", text: payload };
    const fitted = fitDocumentRow(row, { maxResponseChars: 24_000, reserveOverhead: 1500 });
    expect(fitted).not.toBeNull();
    expect(fitted!.chunk.status).toBe("partial");
    expect(fitted!.chunk.truncated).toBe(true);
    expect(fitted!.chunk.total_chars).toBe(payload.length);
    expect(fitted!.chunk.next_cursor).toBeGreaterThan(10_000);
    expect(JSON.stringify(fitted!.row).length + 1500).toBeLessThanOrEqual(24_000);
  });
});
