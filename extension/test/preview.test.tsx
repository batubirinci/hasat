import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "../src/ui/i18n";
import { PreviewGrid } from "../src/ui/sidepanel/PreviewGrid";
import { click, key, render } from "./render";

beforeEach(() => setLang("tr"));
afterEach(() => (document.body.innerHTML = ""));

describe("editable preview", () => {
  const cols = [
    { name: "title", from: "title" },
    { name: "price", from: "price" },
  ];
  const rows = [
    { title: "A", price: "1" },
    { title: "B", price: "2" },
    { title: "C", price: "3" },
  ];
  it("renames a column from its chip (Enter saves)", () => {
    const onCols = vi.fn();
    const { el } = render(<PreviewGrid cols={cols} rows={rows} onCols={onCols} />);
    click(el.querySelector('button[aria-label="price adını değiştir"]'));
    const input = el.querySelector(".chip input") as HTMLInputElement;
    input.value = "fiyat";
    key(input, "Enter");
    expect(onCols).toHaveBeenCalledWith([cols[0], { name: "fiyat", from: "price" }]);
  });
  it("without onRows the rows are read-only; with it rows can be deleted, moved with ↑/↓ and cells edited", () => {
    expect(render(<PreviewGrid cols={cols} rows={rows} onCols={() => {}} />).el.querySelector(".rowctl")).toBeNull();
    const onRows = vi.fn();
    const { el } = render(<PreviewGrid cols={cols} rows={rows} onCols={() => {}} onRows={onRows} />);
    click(el.querySelector('button[aria-label="2. satırı sil"]'));
    expect(onRows).toHaveBeenLastCalledWith([rows[0], rows[2]]);
    key(el.querySelector('button[aria-label^="1. satırı taşı"]'), "ArrowDown");
    expect(onRows).toHaveBeenLastCalledWith([rows[1], rows[0], rows[2]]);
    const cell = el.querySelectorAll("tbody tr")[2].querySelectorAll("td")[2];
    key(cell, "Enter");
    const input = el.querySelector("td.editing input") as HTMLInputElement;
    act(() => {
      input.value = "30";
    });
    key(input, "Enter");
    expect(onRows).toHaveBeenLastCalledWith([rows[0], rows[1], { title: "C", price: "30" }]);
  });
});
