/** The delimiter of a CSV: the most frequent of , ; tab | in the first line outside quotes (a tie goes to the comma). */
function sniffDelimiter(s: string): string {
  const count: Record<string, number> = { ",": 0, ";": 0, "\t": 0, "|": 0 };
  let quoted = false;
  for (const c of s.replace(/^[\r\n]+/, "")) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "\n" || c === "\r")) break;
    else if (!quoted && c in count) count[c]++;
  }
  return Object.keys(count).reduce((best, d) => (count[d] > count[best] ? d : best), ",");
}

/**
 * CSV / TSV text as one object per data row, keyed by the header row. The delimiter is delim, else the most frequent of
 * , ; tab | in the header line (Excel locales write ;). RFC 4180: quoted fields hold the delimiter, newlines and doubled
 * quotes; CRLF, LF or CR end a row; a UTF-8 BOM and empty or blank lines are skipped. With a tab delimiter a " is text,
 * not a quote (a TSV has no quoting: `"Hamlet" Revisited` is the title). A blank or repeated name becomes col_N / name_2;
 * a short row is filled with "", a long row's extra cells are col_N. Values stay text: a CSV has no types, so a number is
 * "3.95" and a missing value is whatever the file writes ("" or "."). A file that ends inside a quote is still read
 * (the open field gets the rest of the file) and onWarn says so.
 */
export function parseCsv(text: string, delim?: string, onWarn?: (why: string) => void): Record<string, string>[] {
  const s = text.replace(/^\uFEFF/, "");
  const d = delim ?? sniffDelimiter(s);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false; // the field was opened with a quote (so "" is a value, not an empty line)
  let inQuote = false;
  const endRow = () => {
    if (row.length || quoted || field.trim()) rows.push([...row, field]); // a blank line is no row
    row = [];
    field = "";
    quoted = false;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuote) {
      if (c !== '"') field += c;
      else if (s[i + 1] === '"') (field += '"'), i++;
      else inQuote = false;
    } else if (c === '"' && d !== "\t" && !field && !quoted) inQuote = quoted = true;
    else if (c === d) (row.push(field), (field = ""), (quoted = false));
    else if (c === "\n" || c === "\r") endRow();
    else field += c;
  }
  if (inQuote) onWarn?.("the file ends inside an open quote — the last row holds the rest of the file (a stray \" in a field?)");
  endRow();
  const [head = [], ...body] = rows;
  const used = new Set<string>();
  const names = head.map((h, i) => {
    const base = h.trim() || `col_${i + 1}`;
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}_${n}`; // a, a, a_2 → a, a_2, a_2_2
    used.add(name);
    return name;
  });
  return body.map((r) => Object.fromEntries(r.map((v, i) => [names[i] ?? `col_${i + 1}`, v]).concat(names.slice(r.length).map((n) => [n, ""]))));
}
