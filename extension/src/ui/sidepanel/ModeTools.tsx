import { useEffect, useState, type ReactNode } from "react";
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_SHOPIFY, DEFAULT_TEXT, imageFileName, type ContactsOptions, type RemoteJob, type Row, type ShopifyOptions, type TextOptions } from "@scraper61/shared";
import { imageRow, type FoundImage } from "../../core/images";
import { isMapsUrl } from "../../core/maps";
import { shopifyInfo, type ShopInfo } from "../../core/shopify";
import type { DetailsJob, ModeJob } from "../../jobs";
import { activeTab, errMsg, toContent } from "../shared";
import { parseUrls } from "./PageTool";
import { SaveRecipe } from "./SaveRecipe";

type Run = (job: ModeJob | DetailsJob) => void;
const host = (u: string) => (URL.canParse(u) ? new URL(u).hostname : "");
const modeJob = (title: string, url: string, job: RemoteJob, tabId?: number): ModeJob => ({ kind: "mode", title, url, job, clean: false, tabId });

function Check({ label, checked, onChange }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="row">
      <input type="checkbox" style={{ width: "auto" }} checked={checked} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
}

function Num({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <label className="row">
      <span style={{ whiteSpace: "nowrap" }}>{label}</span>
      <input type="number" min={min} max={max} value={value} onChange={(e) => onChange(Math.min(max, Math.max(min, Math.floor(Number(e.target.value)) || min)))} />
    </label>
  );
}

/** A URL list, prefilled with the current tab. */
function useUrls(): [string, (s: string) => void, string[]] {
  const [text, setText] = useState("");
  useEffect(() => void activeTab().then((t) => setText((s) => s || (t.url ?? "")), () => {}), []);
  return [text, setText, parseUrls(text)];
}

export function ContactsTool({ onRun }: { onRun: Run }) {
  const [text, setText, urls] = useUrls();
  const [o, setO] = useState<ContactsOptions>(DEFAULT_CONTACTS);
  const set = (p: Partial<ContactsOptions>) => setO({ ...o, ...p });
  return (
    <div className="card">
      <h3>Email & social extractor</h3>
      <textarea rows={4} placeholder="One URL per line" value={text} onChange={(e) => setText(e.target.value)} />
      <Check label="Emails (plain, obfuscated like “name [at] site [dot] com”, mailto)" checked={o.emails} onChange={(emails) => set({ emails })} />
      <Check label="Social links (LinkedIn, X, Facebook, Instagram, YouTube, TikTok, GitHub, Pinterest)" checked={o.social} onChange={(social) => set({ social })} />
      <Num label="Sub-page depth" value={o.maxDepth} min={0} max={3} onChange={(maxDepth) => set({ maxDepth })} />
      <Num label="Sub-pages per page" value={o.maxLinksPerPage} min={1} max={50} onChange={(maxLinksPerPage) => set({ maxLinksPerPage })} />
      <Check label="Stay on the same domain" checked={o.stayOnDomain} onChange={(stayOnDomain) => set({ stayOnDomain })} />
      <button className="primary" disabled={!urls.length} onClick={() => onRun(modeJob(`Contacts · ${host(urls[0])}`, urls[0], { mode: "contacts", urls, contacts: o, options: DEFAULT_OPTIONS }))}>
        Start · {urls.length} URLs
      </button>
      {urls.length > 0 && <SaveRecipe draft={() => ({ mode: "contacts", start: { urls }, contacts: o, options: DEFAULT_OPTIONS })} columns={["_url", "emails"]} defaultName="Contacts" />}
    </div>
  );
}

export function TextTool({ onRun }: { onRun: Run }) {
  const [text, setText, urls] = useUrls();
  const [o, setO] = useState<TextOptions>(DEFAULT_TEXT);
  const set = (p: Partial<TextOptions>) => setO({ ...o, ...p });
  const start = () => onRun({ kind: "details", title: `Text · ${host(urls[0])}`, url: urls[0], urls, steps: [{ kind: "text", options: o }], options: DEFAULT_OPTIONS, clean: false });
  return (
    <div className="card">
      <h3>Page text extractor</h3>
      <textarea rows={4} placeholder="One URL per line" value={text} onChange={(e) => setText(e.target.value)} />
      <Check label="Clean text (whitespace, repeated lines)" checked={o.cleanText} onChange={(cleanText) => set({ cleanText })} />
      <Check label="Remove ads and share / cookie blocks" checked={o.removeAds} onChange={(removeAds) => set({ removeAds })} />
      <Check label="Remove navigation, header and footer" checked={o.removeNavigation} onChange={(removeNavigation) => set({ removeNavigation })} />
      <Check label="Include page metadata" checked={o.includeMetadata} onChange={(includeMetadata) => set({ includeMetadata })} />
      <button className="primary" disabled={!urls.length} onClick={start}>
        Start · {urls.length} URLs
      </button>
      {urls.length > 0 && <SaveRecipe draft={() => ({ mode: "text", start: { urls }, text: o, options: DEFAULT_OPTIONS })} columns={["_url", "title"]} defaultName="Text" />}
    </div>
  );
}

export function ShopifyTool({ onRun }: { onRun: Run }) {
  const [url, setUrl] = useState("");
  const [info, setInfo] = useState<ShopInfo | null>(null);
  const [o, setO] = useState<ShopifyOptions>(DEFAULT_SHOPIFY);
  const [collections, setCollections] = useState("");
  const [maxRows, setMaxRows] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => void activeTab().then((t) => setUrl((s) => s || (t.url ? new URL(t.url).origin : "")), () => {}), []);
  const options = { ...DEFAULT_OPTIONS, maxItems: Number(maxRows) > 0 ? Math.floor(Number(maxRows)) || undefined : undefined };
  const opts: ShopifyOptions = { ...o, ...(collections.trim() ? { collections: collections.split(/[\s,]+/).filter(Boolean) } : {}) };
  async function detect() {
    setErr("");
    setInfo(null);
    try {
      const i = await shopifyInfo(new URL(url).origin);
      if (!i) throw new Error("Not a Shopify store (no /meta.json or /products.json).");
      setInfo(i);
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  return (
    <div className="card">
      <h3>Shopify extractor</h3>
      <input placeholder="Store URL, e.g. https://shop.example.com" value={url} onChange={(e) => (setUrl(e.target.value), setInfo(null))} />
      <button onClick={() => void detect()}>Detect store</button>
      {info && (
        <div className="muted">
          <b>{info.name}</b> {info.domain && `· ${info.domain}`} · {info.products ?? "?"} products · {info.collections ?? "?"} collections {info.currency && `· ${info.currency}`} {info.location && `· ${info.location}`}
        </div>
      )}
      <Check label="Detail pass (barcodes, inventory: one request per product)" checked={o.detailPass} onChange={(detailPass) => setO({ ...o, detailPass })} />
      <Check label="In-stock variants only" checked={o.inStockOnly} onChange={(inStockOnly) => setO({ ...o, inStockOnly })} />
      <input placeholder="Collection handles (optional, comma-separated)" value={collections} onChange={(e) => setCollections(e.target.value)} />
      <label className="row">
        <span style={{ flex: 1 }}>Max rows (stops after a whole product)</span>
        <input type="number" min={1} style={{ width: 90 }} placeholder="no limit" value={maxRows} onChange={(e) => setMaxRows(e.target.value)} />
      </label>
      {err && <div className="error">{err}</div>}
      <button className="primary" disabled={!info} onClick={() => onRun(modeJob(`Shopify · ${host(url)}`, url, { mode: "shopify", url, shopify: opts, options }))}>
        Start extraction
      </button>
      {info && <SaveRecipe draft={() => ({ mode: "shopify", start: { urls: [url] }, shopify: opts, options })} columns={["Handle", "Variant SKU"]} defaultName={info.name || "Shopify"} />}
    </div>
  );
}

export function MapsTool({ onRun }: { onRun: Run }) {
  const [max, setMax] = useState(100);
  const [err, setErr] = useState("");
  async function start() {
    setErr("");
    try {
      const t = await activeTab();
      if (!isMapsUrl(t.url ?? "")) throw new Error("Open Google Maps in this tab and search for places first.");
      onRun(modeJob(`Maps · ${t.title ?? "places"}`, t.url!, { mode: "maps", url: t.url!, options: { ...DEFAULT_OPTIONS, maxItems: max } }, t.id));
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  return (
    <div className="card">
      <h3>Google Maps extractor</h3>
      <p className="muted">Search Google Maps in this tab (e.g. “coffee in Berlin”), then start. The results list is scrolled in this tab; each place is opened in a background tab.</p>
      <Num label="Max places" value={max} min={1} max={1000} onChange={setMax} />
      {err && <div className="error">{err}</div>}
      <button className="primary" onClick={() => void start()}>
        Start extraction
      </button>
    </div>
  );
}

export function ImagesTool({ onRun }: { onRun: Run }) {
  const [page, setPage] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [off, setOff] = useState<Set<string>>(new Set()); // unchecked groups
  const [template, setTemplate] = useState("{index}-{name}");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const byGroup = new Map<string, Row[]>();
  for (const r of rows) byGroup.set(r.group, [...(byGroup.get(r.group) ?? []), r]);
  const groups = [...byGroup].sort((a, b) => b[1].length - a[1].length);
  const chosen = rows.filter((r) => !off.has(r.group));

  async function scan() {
    setErr("");
    try {
      const t = await activeTab();
      const { images } = await toContent<{ images: FoundImage[] }>(t.id, { cmd: "images" });
      const reps: [number, number][] = [];
      setPage(t.url ?? "");
      setRows(images.map((i) => imageRow(i, t.url ?? "", reps)));
      setOff(new Set());
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  async function download() {
    setErr("");
    try {
      // first: the click is the gesture permissions.request needs
      if (!(await chrome.permissions.request({ permissions: ["downloads"] }))) throw new Error("Downloading needs the downloads permission.");
      const folder = `scraper61-${host(page) || "images"}-${new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;
      for (const [k, r] of chosen.entries()) await chrome.downloads.download({ url: r.url, filename: `${folder}/${imageFileName(template, r, k + 1)}`, conflictAction: "uniquify" });
      setMsg(`${chosen.length} downloads started → Downloads/${folder}`);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <div className="card">
      <h3>Image downloader</h3>
      <button onClick={() => void scan()}>{rows.length ? "Scan again" : "Scan this page"}</button>
      {groups.map(([g, items]) => (
        <label key={g} className="row">
          <input type="checkbox" style={{ width: "auto" }} checked={!off.has(g)} onChange={(e) => setOff((s) => (e.target.checked ? new Set([...s].filter((x) => x !== g)) : new Set([...s, g])))} />
          <span style={{ flex: 1 }}>
            {g} · {items.length} · {items[0].size}
          </span>
          {items.slice(0, 3).map((i) => (
            <img key={i.url} src={i.url} alt="" style={{ width: 28, height: 28, objectFit: "cover", borderRadius: 4 }} />
          ))}
        </label>
      ))}
      {rows.length > 0 && (
        <>
          <input value={template} onChange={(e) => setTemplate(e.target.value)} title="{index}, {name}, {alt}, {width}, {height}, {group}, {size}, {host} or any column" />
          <div className="muted">File names: {chosen[0] ? imageFileName(template, chosen[0], 1) : "—"}</div>
          <button className="primary" disabled={!chosen.length} onClick={() => void download()}>
            Download {chosen.length} images
          </button>
          <button onClick={() => onRun(modeJob(`Images · ${host(page)}`, page, { mode: "images", urls: [page], options: DEFAULT_OPTIONS }))}>Extract to table</button>
          <SaveRecipe draft={() => ({ mode: "images", start: { urls: [page] }, options: DEFAULT_OPTIONS, sinks: [{ type: "images_dir", template }] })} columns={["url"]} defaultName="Images" />
        </>
      )}
      {msg && <div className="muted">{msg}</div>}
      {err && <div className="error">{err}</div>}
    </div>
  );
}
