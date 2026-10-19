import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Row } from "@hasat/shared";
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
  it("without onRows the rows are read-only; with it rows can be deleted, moved with ↑/↓ and cells edited (as changes to apply to the rows)", () => {
    expect(render(<PreviewGrid cols={cols} rows={rows} onCols={() => {}} />).el.querySelector(".rowctl")).toBeNull();
    const onRows = vi.fn();
    const { el } = render(<PreviewGrid cols={cols} rows={rows} onCols={() => {}} onRows={onRows} />);
    const last = () => onRows.mock.lastCall![0](rows);
    click(el.querySelector('button[aria-label="2. satırı sil"]'));
    expect(last()).toEqual([rows[0], rows[2]]);
    key(el.querySelector('button[aria-label^="1. satırı taşı"]'), "ArrowDown");
    expect(last()).toEqual([rows[1], rows[0], rows[2]]);
    const cell = el.querySelectorAll("tbody tr")[2].querySelectorAll("td")[2];
    key(cell, "Enter");
    const input = el.querySelector("td.editing input") as HTMLInputElement;
    act(() => {
      input.value = "30";
    });
    key(input, "Enter");
    expect(last()).toEqual([rows[0], rows[1], { title: "C", price: "30" }]);
  });
  it("a row moved with the keyboard keeps focus on its handle (stable row keys)", () => {
    let data: Row[] = rows;
    const ui = () => <PreviewGrid cols={cols} rows={data} onCols={() => {}} onRows={(apply) => (data = apply(data))} />;
    const { el, rerender } = render(ui());
    const handle = el.querySelector('button[aria-label^="1. satırı taşı"]') as HTMLElement;
    handle.focus();
    key(handle, "ArrowDown");
    rerender(ui());
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^2\. satırı taşı/);
    expect(document.activeElement?.closest("tr")?.textContent).toContain("A");
  });
});
