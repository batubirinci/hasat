import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";
import type { Row } from "@hasat/shared";
import { toCSV, toJSON, toJSONL, toTSV } from "../../core/export";
import { t } from "../i18n";
import { allSampleColumns } from "../../core/stratifiedSample";
import { geoEligible } from "../../core/geoSelection";
import { GeoDialog } from "./GeoDialog";
import { SampleDialog } from "./SampleDialog";
import { RecipientDialog } from "./RecipientDialog";
import { Icon } from "../icons";
import { download, errMsg } from "../shared";

/** "Dışa aktar ▾": the rows as shown in CSV, Excel, JSON, JSONL or to the clipboard (TSV, pastes into a spreadsheet). A native <details>, so it opens with Enter/Space. */
export function ExportMenu({ name, columns, rows, recipientScope, verifyRecipient, sampleSource }: { name: string; columns: string[]; rows: Row[]; recipientScope?: string; sampleSource?: Row[]; verifyRecipient?: ()=>Promise<boolean> }) {
  const [geoOpen,setGeoOpen]=useState(false);
  const [sampleOpen,setSampleOpen]=useState(false);
  const canSample=!!recipientScope&&!!verifyRecipient&&!!sampleSource?.length&&sampleSource.length===rows.length&&columns.length>0;
  const sampleCols=useMemo(()=>(sampleOpen||geoOpen)&&canSample?allSampleColumns(columns,sampleSource!):[],[sampleOpen,geoOpen,canSample,columns,sampleSource]);
  useEffect(()=>{if(!canSample){setSampleOpen(false);setGeoOpen(false); }},[canSample]);
  const [recipientOpen,setRecipientOpen]=useState(false);
  const menu = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const canGeo=useMemo(()=>canSample&&geoEligible(columns,sampleSource!),[canSample,columns,sampleSource]);
  const [note, setNote] = useState("");
  // The toolbar wraps. Right-align by default, then keep the *whole* popup inside
  // the viewport even when its control ends up near either edge (or is resized).
  useLayoutEffect(() => {
    const anchor = menu.current;
    const panel = anchor?.querySelector<HTMLDivElement>(".menu-list");
    if (!open || !anchor || !panel) return;
    const place = () => {
      if (!anchor.open) return;
      const width = document.documentElement.clientWidth;
      if (!width) return;
      const inset = Math.min(8, width / 4);
      const available = width - 2 * inset;
      panel.style.minWidth = `${Math.min(190, available)}px`;
      panel.style.maxWidth = `${available}px`;
      const w = panel.getBoundingClientRect().width;
      const right = anchor.getBoundingClientRect().right;
      const left = Math.max(inset, Math.min(right - w, width - inset - w));
      panel.style.right = `${right - w - left}px`;
    };
    place();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(place);
    observer?.observe(anchor);
    observer?.observe(panel);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => menu.current && !menu.current.contains(e.target as Node) && (menu.current.open = false);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const base = name.replace(/[^\w.-]+/g, "_").slice(0, 60) || "data";
  const formats: [string, () => unknown][] = [
    ["CSV", () => download(`${base}.csv`, toCSV(columns, rows), "text/csv;charset=utf-8")],
    [
      "Excel",
      () => {
        const ws = XLSX.utils.json_to_sheet(rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? ""]))), { header: columns });
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "data");
        XLSX.writeFile(wb, `${base}.xlsx`);
      },
    ],
    ["JSON", () => download(`${base}.json`, toJSON(columns, rows), "application/json")],
    ["JSONL", () => download(`${base}.jsonl`, toJSONL(columns, rows), "application/x-ndjson")],
    [
      t("export.copy"),
      async () => {
        await navigator.clipboard.writeText(toTSV(columns, rows));
        setNote(t("export.copied", { count: rows.length }));
      },
    ],
  ];
  async function run(f: () => unknown) {
    if (menu.current) menu.current.open = false;
    setNote("");
    try {
      await f();
    } catch (e) {
      setNote(errMsg(e));
    }
  }
  return (
    <span className="row">
      {note && (
        <span className="muted" role="status">
          {note}
        </span>
      )}
      <details
        className="menu"
        ref={menu}
        onToggle={(e) => setOpen(e.currentTarget.open)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !e.currentTarget.open) return;
          e.currentTarget.open = false;
          e.currentTarget.querySelector("summary")?.focus();
        }}
      >
        <summary className="btn btn-secondary">
          <Icon name="download" /> {t("export.title")} <Icon name="chevron" size={14} />
        </summary>
        <div className="menu-list">
          {recipientScope && verifyRecipient && <button type="button" className="menu-item" onClick={()=>{if(menu.current)menu.current.open=false;setRecipientOpen(true);}}>{t("recipient.open")}</button>}
          {canSample && <button type="button" className="menu-item" onClick={()=>{if(menu.current)menu.current.open=false;setSampleOpen(true);}}>{t("sample.open")}</button>}
          {canGeo && <button type="button" className="menu-item" onClick={()=>{if(menu.current)menu.current.open=false;setGeoOpen(true);}}>{t("geo.open")}</button>}
          {formats.map(([label, f]) => (
            <button key={label} type="button" className="menu-item" onClick={() => void run(f)}>
              {label}
            </button>
          ))}
        </div>
      </details>
      {geoOpen && canGeo && <GeoDialog key={recipientScope} columns={sampleCols} rows={sampleSource!} verify={verifyRecipient!} onClose={()=>{setGeoOpen(false);menu.current?.querySelector("summary")?.focus();}}/>}
      {sampleOpen && canSample && <SampleDialog key={recipientScope} scope={recipientScope!} columns={sampleCols} rows={sampleSource!} verify={verifyRecipient!} onClose={()=>{setSampleOpen(false);menu.current?.querySelector("summary")?.focus();}}/>}
      {recipientOpen && recipientScope && verifyRecipient && <RecipientDialog verifySource={verifyRecipient} key={recipientScope} scope={recipientScope} columns={columns} rows={rows} onClose={()=>{setRecipientOpen(false);menu.current?.querySelector("summary")?.focus();}}/>}
    </span>
  );
}
