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

  it("a header only, an empty body and an unterminated quote give no throw; the unterminated quote is reported", () => {
    expect(parseCsv("a,b\n")).toEqual([]);
    expect(parseCsv("")).toEqual([]);
    const warned: string[] = [];
    expect(parseCsv('a\n"open', undefined, (w) => warned.push(w))).toEqual([{ a: "open" }]);
    expect(warned).toEqual(['the file ends inside an open quote — the last row holds the rest of the file (a stray " in a field?)']);
    expect(parseCsv('a\n"closed"\n', undefined, (w) => warned.push(w))).toEqual([{ a: "closed" }]);
    expect(warned).toHaveLength(1); // a closed quote does not warn
  });

  it("the delimiter is the most frequent of , ; tab | in the header line outside quotes (Excel locales write ;); a comma wins a tie and an empty file", () => {
    expect(parseCsv("geo;time;value\nDE;2020;1,5\n")).toEqual([{ geo: "DE", time: "2020", value: "1,5" }]);
    expect(parseCsv("a|b|c\n1|2|3\n")).toEqual([{ a: "1", b: "2", c: "3" }]);
    expect(parseCsv("a\tb\n1\t2\n")).toEqual([{ a: "1", b: "2" }]);
    expect(parseCsv('"a;b;c",d\n1,2\n')).toEqual([{ "a;b;c": "1", d: "2" }]); // the ; are inside a quote
    expect(parseCsv("\n\na;b\n1;2\n")).toEqual([{ a: "1", b: "2" }]); // leading blank lines
    expect(parseCsv("a,b;c\n1,2;3\n")).toEqual([{ a: "1", "b;c": "2;3" }]); // a tie (one each): the comma
    expect(parseCsv("a,b;c;d\n1,2;3;4\n", ",")).toEqual([{ a: "1", "b;c;d": "2;3;4" }]); // an explicit delimiter wins
    expect(parseCsv("onecolumn\nx\n")).toEqual([{ onecolumn: "x" }]);
  });

  it("with a tab delimiter a quote is text: a TSV title in quotes keeps them and a stray quote does not swallow the file", () => {
    expect(parseCsv('title\tyear\n"Hamlet" Revisited\t2001\n', "\t")).toEqual([{ title: '"Hamlet" Revisited', year: "2001" }]);
    const warned: string[] = [];
    expect(parseCsv('a\tb\n"Weird\t1\nnext\t2\n', "\t", (w) => warned.push(w))).toEqual([{ a: '"Weird', b: "1" }, { a: "next", b: "2" }]);
    expect(parseCsv('a\tb\n"Weird\t1\nnext\t2\n')).toHaveLength(2); // the tab found in the header
    expect(warned).toEqual([]);
    expect(parseCsv('a,b\n"x\ty",2\n', ",")).toEqual([{ a: "x\ty", b: "2" }]); // a comma CSV still quotes
  });

  it("a repeated name takes the next free suffix (a, a, a_2 keeps all three columns)", () => {
    expect(parseCsv("a,a,a_2\n1,2,3\n")).toEqual([{ a: "1", a_2: "2", a_2_2: "3" }]);
    expect(parseCsv("col_2,,x\n1,2,3\n")).toEqual([{ col_2: "1", col_2_2: "2", x: "3" }]);
  });

  it("a blank line (spaces only) is not a row; a quoted empty value is; a BOM before a quoted header is dropped", () => {
    expect(parseCsv("a,b\n1,2\n   \n\t\n3,4\n")).toEqual([{ a: "1", b: "2" }, { a: "3", b: "4" }]);
    expect(parseCsv('a\n""\n')).toEqual([{ a: "" }]); // "" is a value, not an empty line
    expect(parseCsv('\uFEFF"name","note"\n1,2\n')).toEqual([{ name: "1", note: "2" }]);
    expect(parseCsv("a,b\r\n1,2\r\n\r\n3,4\r\n")).toEqual([{ a: "1", b: "2" }, { a: "3", b: "4" }]); // CRLF is one line break
  });
});
