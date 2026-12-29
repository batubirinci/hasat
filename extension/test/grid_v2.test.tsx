import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Row } from "@hasat/shared";
import { applyColumnFilters } from "../src/core/arrange";
import { DataGrid } from "../src/ui/grid/DataGrid";
import { setLang } from "../src/ui/i18n";
import { click, render } from "./render";

beforeAll(() => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
});

const downloadMock = vi.fn(async () => 1);
beforeEach(() => {
  setLang("tr");
  downloadMock.mockReset();
  vi.stubGlobal("chrome", {
    downloads: { download: downloadMock },
    permissions: { request: async () => true },
  });
});
afterEach(() => void (document.body.innerHTML = ""));

function setVal(el: HTMLInputElement | HTMLSelectElement, v: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
  act(() => {
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("WP4: DataGrid column filters & Gallery multi-select download", () => {
  const productRows: Row[] = [
    { name: "Canvas Tote", price_amount: 35, tag: "eco", image: "https://cdn.shop.test/tote.jpg" },
    { name: "Leather Jacket", price_amount: 120, tag: "", image: "https://cdn.shop.test/jacket.jpg" },
    { name: "Wool Scarf", price_amount: 45, tag: "winter", image: "https://cdn.shop.test/scarf.png" },
  ];

  it("applyColumnFilters supports nonEmpty, text contains, and numeric min/max (e.g. price_amount <= 50)", () => {
    expect(applyColumnFilters(productRows, [{ col: "price_amount", max: 50 }]).map((r) => r.name)).toEqual(["Canvas Tote", "Wool Scarf"]);
    expect(applyColumnFilters(productRows, [{ col: "price_amount", min: 40, max: 100 }]).map((r) => r.name)).toEqual(["Wool Scarf"]);
    expect(applyColumnFilters(productRows, [{ col: "tag", nonEmpty: true }]).map((r) => r.name)).toEqual(["Canvas Tote", "Wool Scarf"]);
    expect(applyColumnFilters(productRows, [{ col: "name", contains: "scarf" }]).map((r) => r.name)).toEqual(["Wool Scarf"]);
  });

  it("filters rows live in DataGrid UI using the column quick-filter bar", () => {
    const { el } = render(<DataGrid columns={["name", "price_amount", "tag"]} rows={productRows} />);
    const toggleBtn = el.querySelector<HTMLButtonElement>("button[data-grid-filter-toggle]")!;
    expect(toggleBtn).toBeTruthy();
    click(toggleBtn);

    setVal(el.querySelector<HTMLSelectElement>("select[data-filter-col]")!, "price_amount");
    setVal(el.querySelector<HTMLInputElement>("input[data-filter-max]")!, "50");

    const visibleNames = [...el.querySelectorAll(".tr:not(.th)")].map((r) => r.querySelectorAll(".td")[1]?.textContent);
    expect(visibleNames).toEqual(["Canvas Tote", "Wool Scarf"]);
  });

  it("supports multi-select checkboxes and templated filename download in Gallery view", async () => {
    const { el } = render(<DataGrid columns={["name", "price_amount", "image"]} rows={productRows} />);
    // Switch to Gallery view
    const galleryBtn = [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Galeri")!;
    click(galleryBtn);

    const checks = el.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-gallery-check]');
    expect(checks.length).toBe(3);

    // Select 1st and 3rd images
    click(checks[0]);
    click(checks[2]);

    const tpl = el.querySelector<HTMLInputElement>("input[data-gallery-template]")!;
    setVal(tpl, "{name}-{i}");

    const dlBtn = el.querySelector<HTMLButtonElement>("button[data-gallery-download]")!;
    expect(dlBtn.disabled).toBe(false);
    click(dlBtn);
    await act(() => new Promise((r) => setTimeout(r, 10)));

    expect(downloadMock).toHaveBeenCalledTimes(2);
    expect(downloadMock).toHaveBeenNthCalledWith(1, {
      url: "https://cdn.shop.test/tote.jpg",
      filename: "hasat/Canvas-Tote-1.jpg",
    });
    expect(downloadMock).toHaveBeenNthCalledWith(2, {
      url: "https://cdn.shop.test/scarf.png",
      filename: "hasat/Wool-Scarf-2.png",
    });
  });
});
