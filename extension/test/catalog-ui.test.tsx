import "fake-indexeddb/auto";
import { act } from "react";
import type { Row } from "@hasat/shared";
import { beforeAll, test, expect, vi } from "vitest";
import { createTable, addRows, getRows } from "../src/db";
import { App } from "../src/ui/masa/App";
import { setLang } from "../src/ui/i18n";
import { render, click, byText } from "./render";
vi.stubGlobal("chrome", {
  runtime: { sendMessage: async () => ({ status: "unpaired" }) },
  storage: { local: { get: async () => ({}) } },
});
let ida: number, idb: number, short: number;
const wait = () => act(() => new Promise((r) => setTimeout(r, 25)));
const sample: Row[] = [
  { name: "Kupa", mpn: "K-1", brand: "Ay" },
  { name: "Kalem", brand: "Ay" },
];
beforeAll(async () => {
  for (const [i, n] of ["A", "B", "short"].entries()) {
    const id = await createTable({
      name: n,
      url: "",
      kind: "list",
      status: "completed",
      columns: ["name", "brand", "mpn"],
      createdAt: i,
      rowCount: 2,
    });
    if (i === 0) ida = id;
    else if (i === 1) idb = id;
    else short = id;
    await addRows(id, 0, i === 2 ? sample.slice(0, 1) : sample);
  }
  setLang("tr");
});
test("actual Masa route and read-only local stores: blocked mismatch, manual decision, result, undo and back", async () => {
  location.hash = "#/runs";
  const { el } = render(<App />);
  await wait();
  const link = byText(el, "a", "Katalogları eşleştir") as HTMLAnchorElement;
  expect(link.hash).toBe("#/catalog-match");
  act(() => {
    location.hash = link.hash;
    dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await wait();
  const press = (p: ParentNode, label: string) => {
    const b = byText(p, "button", label);
    expect(b).toBeTruthy();
    click(b);
  };
  function choose(n: number, id: number) {
    const s = el.querySelectorAll("select")[n];
    act(() => {
      s.value = "p" + id;
      s.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
  press(el, "Karşılaştır");
  expect(el.querySelector('[role="alert"]')?.textContent).toMatch(/farklı/);
  choose(0, ida);
  choose(1, short);
  press(el, "Karşılaştır");
  await wait();
  expect(el.querySelector('[role="alert"]')?.textContent).toMatch(/eksik/);
  expect(el.querySelector("[data-pair]")).toBeNull();
  choose(1, idb);
  press(el, "Karşılaştır");
  await wait();
  expect(el.querySelector("h2")?.textContent).toBe("1 otomatik · 1 inceleme bekliyor");
  const p = el.querySelector('[data-pair="1:1"]')!;
  press(p, "Reddet");
  press(el, "Eşleşmeleri göster");
  expect(el.querySelector("h2")?.textContent).toBe("1 eşleşen çift");
  expect(el.textContent).not.toContain("Kalem");
  press(el, "İncelemeye dön");
  press(el.querySelector('[data-pair="1:1"]')!, "Kararı geri al");
  press(el.querySelector('[data-pair="1:1"]')!, "Onayla");
  press(el, "Eşleşmeleri göster");
  expect(el.querySelector("h2")?.textContent).toBe("2 eşleşen çift");
  expect(el.textContent).toContain("Kalem");
  expect(byText(el, "button", "Eşleşmeleri indir (CSV)")).toBeTruthy();
  press(el, "Katalogları değiştir");
  expect(el.querySelectorAll("select")).toHaveLength(2);
  expect(await getRows(ida)).toEqual(sample);
  expect(await getRows(idb)).toEqual(sample);
});
test("comparison evidence is user-revealable, not repeated as default explanatory copy", async () => {
  location.hash = "#/catalog-match";
  const { el } = render(<App />);
  await wait();
  for (const [idx, id] of [
    [0, ida],
    [1, idb],
  ]) {
    const s = el.querySelectorAll("select")[idx];
    act(() => {
      s.value = "p" + id;
      s.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
  click(byText(el, "button", "Karşılaştır"));
  await wait();
  const detail = el.querySelector('[data-pair="0:0"] details') as HTMLDetailsElement;
  expect(detail).toBeTruthy();
  expect(detail.open).toBe(false);
  expect(detail.querySelector("summary")?.textContent).toBe("Kanıt");
  click(detail.querySelector("summary"));
  expect(detail.open).toBe(true);
  expect(detail.textContent).toContain("K-1");
});
