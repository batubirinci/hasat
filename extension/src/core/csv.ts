/**
 * CSV / TSV text as one object per data row, keyed by the header row. RFC 4180: quoted fields hold the delimiter,
 * newlines and doubled quotes; CRLF, LF or CR end a row; a UTF-8 BOM and empty lines are skipped. A blank or repeated
 * name becomes col_N / name_2; a short row is filled with "", a long row's extra cells are col_N. Values stay text:
 * a CSV has no types, so a number is "3.95" and a missing value is whatever the file writes ("" or ".").
 */
export function parseCsv(text: string, delim = ","): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false; // the field was opened with a quote (so "" is a value, not an empty line)
  let inQuote = false;
  const endRow = () => {
    if (row.length || field || quoted) rows.push([...row, field]);
    row = [];
    field = "";
    quoted = false;
  };
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuote) {
      if (c !== '"') field += c;
      else if (s[i + 1] === '"') (field += '"'), i++;
      else inQuote = false;
    } else if (c === '"' && !field && !quoted) inQuote = quoted = true;
    else if (c === delim) (row.push(field), (field = ""), (quoted = false));
    else if (c === "\n" || c === "\r") (c === "\r" && s[i + 1] === "\n" && i++, endRow());
    else field += c;
  }
  endRow();
  const [head = [], ...body] = rows;
  const seen = new Map<string, number>();
  const names = head.map((h, i) => {
    const base = h.trim() || `col_${i + 1}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n > 1 ? `${base}_${n}` : base;
  });
  return body.map((r) => Object.fromEntries(r.map((v, i) => [names[i] ?? `col_${i + 1}`, v]).concat(names.slice(r.length).map((n) => [n, ""]))));
}
