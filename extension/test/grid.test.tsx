import { act, useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Row } from "@hasat/shared";
import { DataGrid, type GridEdit } from "../src/ui/grid/DataGrid";
import { setLang } from "../src/ui/i18n";
import { byText, click, key, render } from "./render";

// jsdom lays nothing out: give the grid's scroller a height so the virtualizer renders rows
beforeAll(() => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
});
beforeEach(() => setLang("tr"));
afterEach(() => void (document.body.innerHTML = ""));

const rows: Row[] = [
  { name: "b", price: "10" },
  { name: "a", price: "9" },
  { name: "c", price: "100" },
];
const cells = (el: HTMLElement, col = 1) => [...el.querySelectorAll(".tr:not(.th)")].map((r) => r.querySelectorAll(".td")[col]?.textContent);
const type = (input: Element | null, v: string) =>
  act(() => {
    const i = input as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, v);
    i.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("data grid", () => {
  it("read only: rows, numeric sort both ways, search with a count; no edit controls", () => {
    const { el } = render(<DataGrid columns={["name", "price"]} rows={rows} />);
    expect(cells(el)).toEqual(["b", "a", "c"]);
    const price = byText(el, ".gh-sort", "price")!;
    click(price);
    expect(cells(el, 2)).toEqual(["9", "10", "100"]);
    expect(price.closest("[role=columnheader]")?.getAttribute("aria-sort")).toBe("ascending");
    click(price);
    expect(cells(el, 2)).toEqual(["100", "10", "9"]);
    type(el.querySelector("input[type=search]"), "a");
    expect(cells(el)).toEqual(["a"]);
    expect(el.querySelector(".grid-toolbar [role=status]")?.textContent).toBe("1 / 3 satır");
    expect(el.querySelector(".handle, [aria-label^='name sütununu sil']")).toBeNull();
  });

  it("editable: cell edit, row delete with undo, rename, row move by keyboard, column move by Alt+→", () => {
    const save = vi.fn<GridEdit["save"]>();
    const reorder = vi.fn<GridEdit["reorder"]>();
    const { el, rerender } = render(<DataGrid columns={["name", "price"]} rows={rows} edit={{ save, reorder }} />);

    act(() => void el.querySelectorAll(".tr:not(.th)")[0].querySelectorAll(".td")[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    const input = el.querySelector(".td.editing input")!;
    type(input, "bb");
    key(input, "Enter");
    expect(save).toHaveBeenLastCalledWith(["name", "price"], [{ name: "bb", price: "10" }, rows[1], rows[2]]);

    click(el.querySelector('[aria-label="2. satırı sil"]'));
    expect(save).toHaveBeenLastCalledWith(["name", "price"], [rows[0], rows[2]]);
    rerender(<DataGrid columns={["name", "price"]} rows={[rows[0], rows[2]]} edit={{ save, reorder }} />);
    click(byText(el, "button", "Geri al"));
    expect(save).toHaveBeenLastCalledWith(["name", "price"], rows);

    rerender(<DataGrid columns={["name", "price"]} rows={rows} edit={{ save, reorder }} />);
    key(el.querySelector('[aria-label^="1. satırı taşı"]'), "ArrowDown");
    expect(save).toHaveBeenLastCalledWith(["name", "price"], [rows[1], rows[0], rows[2]]);

    click(el.querySelector('[aria-label="name adını değiştir"]'));
    const r = el.querySelector(".gh input")!;
    type(r, "title");
    key(r, "Enter");
    expect(save).toHaveBeenLastCalledWith(["title", "price"], [{ title: "b", price: "10" }, { title: "a", price: "9" }, { title: "c", price: "100" }]);

    act(() => void byText(el, ".gh-sort", "name")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true })));
    expect(reorder).toHaveBeenCalledWith(["price", "name"]);
  });

  it("while sorted or searched rows cannot be moved (the shown order is not the stored one)", () => {
    const { el } = render(<DataGrid columns={["name"]} rows={rows} edit={{ save: vi.fn(), reorder: vi.fn() }} />);
    expect(el.querySelectorAll(".handle")).toHaveLength(3);
    click(byText(el, ".gh-sort", "name"));
    expect(el.querySelectorAll(".handle")).toHaveLength(0);
    expect(el.textContent).toContain("Satır taşımak için sıralamayı ve aramayı temizleyin.");
  });

  it("↓ twice on a row's handle moves that row down two places (the focus follows the row)", () => {
    function Owner() {
      const [data, setData] = useState(rows);
      return <DataGrid columns={["name"]} rows={data} edit={{ save: (_c, r) => setData(r), reorder: () => {} }} />;
    }
    const { el } = render(<Owner />);
    act(() => (el.querySelector('[aria-label^="1. satırı taşı"]') as HTMLElement).focus());
    key(document.activeElement, "ArrowDown");
    key(document.activeElement, "ArrowDown");
    expect(cells(el)).toEqual(["a", "c", "b"]);
    key(document.activeElement, "ArrowUp");
    expect(cells(el)).toEqual(["a", "b", "c"]);
  });
});
