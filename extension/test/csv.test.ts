// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseCsv } from "../src/core/csv";

describe("parseCsv", () => {
  it("the header names the columns, every other row is an item, values stay text (FRED shape)", () => {
    expect(parseCsv("observation_date,DGS10\n2024-01-02,3.95\n2024-01-03,.\n")).toEqual([
      { observation_date: "2024-01-02", DGS10: "3.95" },
      { observation_date: "2024-01-03", DGS10: "." },
    ]);
  });

  it("RFC 4180: quoted fields hold the delimiter, newlines and doubled quotes; CRLF, LF and a lone CR end a row; a UTF-8 BOM is dropped", () => {
    expect(parseCsv('﻿name,note\r\n"Doe, Jane","said ""hi""\nthere"\r\nplain,\n')).toEqual([
      { name: "Doe, Jane", note: 'said "hi"\nthere' },
      { name: "plain", note: "" },
    ]);
    expect(parseCsv("a,b\r1,2\r3,4")).toEqual([{ a: "1", b: "2" }, { a: "3", b: "4" }]);
  });

  it("a tab delimiter reads a TSV; the comma inside is text", () => {
    expect(parseCsv("a\tb\n1,5\t2\n", "\t")).toEqual([{ a: "1,5", b: "2" }]);
  });

  it("blank or repeated names become col_N / name_2; a short row is filled with '', a long row's extras are col_N; empty lines are skipped", () => {
    expect(parseCsv("id,,id,id\n\n1,2,3,4\n\n5\n6,7,8,9,10")).toEqual([
      { id: "1", col_2: "2", id_2: "3", id_3: "4" },
      { id: "5", col_2: "", id_2: "", id_3: "" },
      { id: "6", col_2: "7", id_2: "8", id_3: "9", col_5: "10" },
    ]);
  });

  it("a header only, an empty body and an unterminated quote give no throw", () => {
    expect(parseCsv("a,b\n")).toEqual([]);
    expect(parseCsv("")).toEqual([]);
    expect(parseCsv('a\n"open')).toEqual([{ a: "open" }]);
  });
});
