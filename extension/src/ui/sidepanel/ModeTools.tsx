import { useEffect, useState } from "react";
import { DEFAULT_CONTACTS, DEFAULT_OPTIONS, DEFAULT_SHOPIFY, DEFAULT_TEXT, cellText, imageFileName, type ContactsOptions, type RemoteJob, type Row, type ShopifyOptions, type TextOptions } from "@hasat/shared";
import { imageRow, type FoundImage } from "../../core/images";
import { isMapsUrl } from "../../core/maps";
import { shopifyInfo, type ShopInfo } from "../../core/shopify";
import type { ModeJob } from "../../jobs";
import { num, t } from "../i18n";
import { Button, Card, Field, Toggle } from "../kit";
import { Stepper, useStepper } from "../kit/Stepper";
import { activeTab, errMsg, toContent } from "../shared";
import { parseUrls, UrlsCard } from "./PageTool";
import { RunStep, type ToolProps } from "./RunStep";

const host = (u: string) => (URL.canParse(u) ? new URL(u).hostname : "");
const modeJob = (title: string, url: string, job: RemoteJob, tabId?: number): ModeJob => ({ kind: "mode", title, url, job, clean: false, tabId });

function Num({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <Field label={label}>
      <input className="input" type="number" min={min} max={max} value={value} onChange={(e) => onChange(Math.min(max, Math.max(min, Math.floor(Number(e.target.value)) || min)))} />
    </Field>
  );
}

const Err = ({ text }: { text: string }) =>
  text ? (
    <p className="error" role="alert">
      {text}
    </p>
  ) : null;

/** A URL list, prefilled with the current tab. */
function useUrls(): [string, (s: string) => void, string[]] {
  const [text, setText] = useState("");
  useEffect(() => void activeTab().then((tab) => setText((s) => s || (tab.url ?? "")), () => {}), []);
  return [text, setText, parseUrls(text)];
}

function NextButton({ disabled, onClick }: { disabled?: boolean; onClick: () => void }) {
  return (
    <div className="actions">
      <Button variant="primary" icon="next" disabled={disabled} onClick={onClick}>
        {t("common.next")}
      </Button>
    </div>
  );
}

function RunButton({ disabled, onClick, children }: { disabled?: boolean; onClick: () => void; children?: string }) {
  return (
    <div className="actions">
      <Button variant="primary" icon="next" disabled={disabled} onClick={onClick}>
        {children ?? t("run.start")}
      </Button>
    </div>
  );
}

export function ContactsTool({ run, onRun, onStop, onHome }: ToolProps) {
  const running = !!run?.running;
  const [step, setStep, back] = useStepper(onHome, running);
  const [text, setText, urls] = useUrls();
  const [o, setO] = useState<ContactsOptions>(DEFAULT_CONTACTS);
  const set = (p: Partial<ContactsOptions>) => setO({ ...o, ...p });
  const start = () => {
    setStep(3);
    onRun(modeJob(`${t("tool.contacts")} · ${host(urls[0])}`, urls[0], { mode: "contacts", urls, contacts: o, options: DEFAULT_OPTIONS }));
  };
  return (
    <Stepper title={t("tool.contacts")} step={step} running={running} onBack={back}>
      {step === 1 && (
        <>
          <p className="muted">{t("contacts.intro")}</p>
          <UrlsCard text={text} setText={setText} count={urls.length} />
          <NextButton disabled={!urls.length} onClick={() => setStep(2)} />
        </>
      )}
      {step === 2 && (
        <>
          <Card title={t("card.fields")}>
            <Toggle label={t("contacts.emails")} hint={t("contacts.emailsHint")} checked={o.emails} onChange={(emails) => set({ emails })} />
            <Toggle label={t("contacts.social")} hint={t("contacts.socialHint")} checked={o.social} onChange={(social) => set({ social })} />
          </Card>
          <Card title={t("card.options")}>
            <Num label={t("contacts.depth")} value={o.maxDepth} min={0} max={3} onChange={(maxDepth) => set({ maxDepth })} />
            <Num label={t("contacts.perPage")} value={o.maxLinksPerPage} min={1} max={50} onChange={(maxLinksPerPage) => set({ maxLinksPerPage })} />
            <Toggle label={t("contacts.sameDomain")} checked={o.stayOnDomain} onChange={(stayOnDomain) => set({ stayOnDomain })} />
          </Card>
          <RunButton disabled={!urls.length || running} onClick={start}>
            {t("run.startCount", { count: urls.length })}
          </RunButton>
        </>
      )}
      {step === 3 && (
        <RunStep
          run={run}
          onStop={onStop}
          recipe={{ draft: () => ({ mode: "contacts", start: { urls }, contacts: o, options: DEFAULT_OPTIONS }), columns: ["_url", "emails"], defaultName: t("tool.contacts") }}
          onAgain={() => setStep(2)}
          onHome={onHome}
        />
      )}
    </Stepper>
  );
}

export function TextTool({ run, onRun, onStop, onHome }: ToolProps) {
  const running = !!run?.running;
  const [step, setStep, back] = useStepper(onHome, running);
  const [text, setText, urls] = useUrls();
  const [o, setO] = useState<TextOptions>(DEFAULT_TEXT);
  const set = (p: Partial<TextOptions>) => setO({ ...o, ...p });
  const start = () => {
    setStep(3);
    onRun({ kind: "details", title: `${t("tool.text")} · ${host(urls[0])}`, url: urls[0], urls, steps: [{ kind: "text", options: o }], options: DEFAULT_OPTIONS, clean: false });
  };
  return (
    <Stepper title={t("tool.text")} step={step} running={running} onBack={back}>
      {step === 1 && (
        <>
          <p className="muted">{t("text.intro")}</p>
          <UrlsCard text={text} setText={setText} count={urls.length} />
          <NextButton disabled={!urls.length} onClick={() => setStep(2)} />
        </>
      )}
      {step === 2 && (
        <>
          <Card title={t("card.options")}>
            <Toggle label={t("text.clean")} checked={o.cleanText} onChange={(cleanText) => set({ cleanText })} />
            <Toggle label={t("text.ads")} checked={o.removeAds} onChange={(removeAds) => set({ removeAds })} />
            <Toggle label={t("text.nav")} checked={o.removeNavigation} onChange={(removeNavigation) => set({ removeNavigation })} />
            <Toggle label={t("text.meta")} checked={o.includeMetadata} onChange={(includeMetadata) => set({ includeMetadata })} />
          </Card>
          <RunButton disabled={!urls.length || running} onClick={start}>
            {t("run.startCount", { count: urls.length })}
          </RunButton>
        </>
      )}
      {step === 3 && (
        <RunStep
          run={run}
          onStop={onStop}
          recipe={{ draft: () => ({ mode: "text", start: { urls }, text: o, options: DEFAULT_OPTIONS }), columns: ["_url", "title"], defaultName: t("tool.text") }}
          onAgain={() => setStep(2)}
          onHome={onHome}
        />
      )}
    </Stepper>
  );
}

export function ShopifyTool({ run, onRun, onStop, onHome }: ToolProps) {
  const running = !!run?.running;
  const [step, setStep, back] = useStepper(onHome, running);
  const [url, setUrl] = useState("");
  const [info, setInfo] = useState<ShopInfo | null>(null);
  const [o, setO] = useState<ShopifyOptions>(DEFAULT_SHOPIFY);
  const [collections, setCollections] = useState("");
  const [maxRows, setMaxRows] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => void activeTab().then((tab) => setUrl((s) => s || (tab.url ? new URL(tab.url).origin : "")), () => {}), []);
  const options = { ...DEFAULT_OPTIONS, maxItems: Number(maxRows) > 0 ? Math.floor(Number(maxRows)) || undefined : undefined };
  const opts: ShopifyOptions = { ...o, ...(collections.trim() ? { collections: collections.split(/[\s,]+/).filter(Boolean) } : {}) };
  async function detect() {
    setErr("");
    setInfo(null);
    setBusy(true);
    try {
      const i = await shopifyInfo(new URL(url).origin);
      if (!i) throw new Error(t("shopify.notStore"));
      setInfo(i);
      setStep(2);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  const start = () => {
    setStep(3);
    onRun(modeJob(`Shopify · ${host(url)}`, url, { mode: "shopify", url, shopify: opts, options }));
  };
  return (
    <Stepper title={t("tool.shopify")} step={step} running={running} onBack={back}>
      {step === 1 && (
        <Card>
          <p className="muted">{t("shopify.intro")}</p>
          <Field label={t("shopify.url")}>
            <input className="input mono" placeholder="https://shop.example.com" value={url} onChange={(e) => (setUrl(e.target.value), setInfo(null))} />
          </Field>
          <Button variant="primary" icon="shopify" disabled={busy || !URL.canParse(url)} onClick={() => void detect()}>
            {t("shopify.detect")}
          </Button>
          <Err text={err} />
        </Card>
      )}
      {step === 2 && info && (
        <>
          <Card title={info.name}>
            <p className="muted">
              {[info.domain, info.products === null ? "" : t("shopify.products", { count: info.products }), info.collections === null ? "" : t("shopify.collections", { count: info.collections }), info.currency, info.location].filter(Boolean).join(" · ")}
            </p>
          </Card>
          <Card title={t("card.options")}>
            <Toggle label={t("shopify.detail")} hint={t("shopify.detailHint")} checked={o.detailPass} onChange={(detailPass) => setO({ ...o, detailPass })} />
            <Toggle label={t("shopify.inStock")} checked={o.inStockOnly} onChange={(inStockOnly) => setO({ ...o, inStockOnly })} />
            <Field label={t("shopify.collectionsField")} hint={t("shopify.collectionsHint")}>
              <input className="input mono" value={collections} onChange={(e) => setCollections(e.target.value)} />
            </Field>
            <Field label={t("shopify.maxRows")} hint={t("shopify.maxRowsHint")}>
              <input className="input" type="number" min={1} placeholder={t("opt.noLimit")} value={maxRows} onChange={(e) => setMaxRows(e.target.value)} />
            </Field>
          </Card>
          <RunButton disabled={running} onClick={start} />
        </>
      )}
      {step === 3 && (
        <RunStep
          run={run}
          onStop={onStop}
          recipe={{ draft: () => ({ mode: "shopify", start: { urls: [url] }, shopify: opts, options }), columns: ["Handle", "Variant SKU"], defaultName: info?.name || "Shopify" }}
          onAgain={() => setStep(2)}
          onHome={onHome}
        />
      )}
    </Stepper>
  );
}

export function MapsTool({ run, onRun, onStop, onHome }: ToolProps) {
  const running = !!run?.running;
  const [step, setStep, back] = useStepper(onHome, running);
  const [max, setMax] = useState(100);
  const [err, setErr] = useState("");
  async function check() {
    setErr("");
    try {
      const tab = await activeTab();
      if (!isMapsUrl(tab.url ?? "")) throw new Error(t("maps.notMaps"));
      setStep(2);
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  async function start() {
    setErr("");
    try {
      const tab = await activeTab();
      if (!isMapsUrl(tab.url ?? "")) throw new Error(t("maps.notMaps"));
      setStep(3);
      onRun(modeJob(`Maps · ${tab.title ?? t("maps.untitled")}`, tab.url!, { mode: "maps", url: tab.url!, options: { ...DEFAULT_OPTIONS, maxItems: max } }, tab.id));
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  return (
    <Stepper title={t("tool.maps")} step={step} running={running} onBack={back}>
      {step === 1 && (
        <>
          <Card>
            <p>{t("maps.intro")}</p>
            <p className="muted">{t("maps.how")}</p>
            <Err text={err} />
          </Card>
          <NextButton onClick={() => void check()} />
        </>
      )}
      {step === 2 && (
        <>
          <Card title={t("card.options")}>
            <Num label={t("maps.max")} value={max} min={1} max={1000} onChange={setMax} />
          </Card>
          <Err text={err} />
          <RunButton disabled={running} onClick={() => void start()} />
        </>
      )}
      {step === 3 && <RunStep run={run} onStop={onStop} onAgain={() => setStep(2)} onHome={onHome} />}
    </Stepper>
  );
}

export function ImagesTool({ run, onRun, onStop, onHome }: ToolProps) {
  const running = !!run?.running;
  const [step, setStep, back] = useStepper(onHome, running);
  const [page, setPage] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [off, setOff] = useState<Set<string>>(new Set()); // unchecked groups
  const [hideSmall, setHideSmall] = useState(false);
  const [template, setTemplate] = useState("{index}-{name}");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const visibleRows = hideSmall ? rows.filter((r) => cellText(r.size) !== "icon" && cellText(r.size) !== "small") : rows;
  const byGroup = new Map<string, Row[]>();
  for (const r of visibleRows) byGroup.set(cellText(r.group), [...(byGroup.get(cellText(r.group)) ?? []), r]);
  const groups = [...byGroup].sort((a, b) => b[1].length - a[1].length);
  const chosen = visibleRows.filter((r) => !off.has(cellText(r.group)));
  const templatePresets = ["{index}-{name}", "{group}-{index}", "{alt}-{index}", "{host}-{index}"];

  async function scan() {
    setErr("");
    setBusy(true);
    try {
      const tab = await activeTab();
      const { images } = await toContent<{ images: FoundImage[] }>(tab.id, { cmd: "images" });
      const reps: [number, number][] = [];
      setPage(tab.url ?? "");
      setRows(images.map((i) => imageRow(i, tab.url ?? "", reps)));
      setOff(new Set());
      if (images.length) setStep(2);
      else setErr(t("images.none"));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    setErr("");
    try {
      // first: the click is the gesture permissions.request needs
      if (!(await chrome.permissions.request({ permissions: ["downloads"] }))) throw new Error(t("images.needPermission"));
      const folder = `hasat-${host(page) || "images"}-${new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;
      for (const [k, r] of chosen.entries()) await chrome.downloads.download({ url: cellText(r.url), filename: `${folder}/${imageFileName(template, r, k + 1)}`, conflictAction: "uniquify" });
      setMsg(t("images.started", { count: chosen.length, folder }));
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  const start = () => {
    setStep(3);
    onRun(modeJob(`${t("tool.images")} · ${host(page)}`, page, { mode: "images", urls: [page], options: DEFAULT_OPTIONS }));
  };

  return (
    <Stepper title={t("tool.images")} step={step} running={running} onBack={back}>
      {step === 1 && (
        <Card>
          <p className="muted">{t("images.intro")}</p>
          <Button variant="primary" icon="images" disabled={busy} onClick={() => void scan()}>
            {rows.length ? t("images.rescan") : t("images.scan")}
          </Button>
          <Err text={err} />
        </Card>
      )}
      {step === 2 && (
        <>
          <Card title={t("images.groups")} actions={<span className="muted">{t("images.chosen", { count: chosen.length })}</span>}>
            <Toggle label={t("images.hideSmall")} hint={t("images.hideSmallHint")} checked={hideSmall} onChange={setHideSmall} />
            {groups.map(([g, items]) => (
              <label key={g} className="choice">
                <input type="checkbox" checked={!off.has(g)} onChange={(e) => setOff((s) => (e.target.checked ? new Set([...s].filter((x) => x !== g)) : new Set([...s, g])))} />
                <span className="grow">
                  <b>{g}</b>
                  <span className="muted">
                    {num(items.length)} · {items[0].size}
                  </span>
                </span>
                {items.slice(0, 3).map((i) => (
                  <img key={cellText(i.url)} className="thumb" src={cellText(i.url)} alt="" />
                ))}
              </label>
            ))}
          </Card>
          <Card title={t("card.options")}>
            <Field label={t("images.names")} hint={t("images.namesHint", { example: chosen[0] ? imageFileName(template, chosen[0], 1) : "—" })}>
              <input className="input mono" value={template} onChange={(e) => setTemplate(e.target.value)} />
            </Field>
            <div className="row wrap" style={{ gap: "6px", marginBottom: "8px" }}>
              {templatePresets.map((preset) => (
                <Button key={preset} variant={template === preset ? "primary" : "ghost"} onClick={() => setTemplate(preset)}>
                  {preset}
                </Button>
              ))}
            </div>
            <Button icon="download" disabled={!chosen.length} onClick={() => void download()}>
              {t("images.download", { count: chosen.length })}
            </Button>
            {msg && (
              <p className="muted" role="status">
                {msg}
              </p>
            )}
          </Card>
          <Err text={err} />
          <RunButton disabled={running || !page} onClick={start}>
            {t("images.toTable")}
          </RunButton>
        </>
      )}
      {step === 3 && (
        <RunStep
          run={run}
          onStop={onStop}
          recipe={{ draft: () => ({ mode: "images", start: { urls: [page] }, options: DEFAULT_OPTIONS, sinks: [{ type: "images_dir", template }] }), columns: ["url"], defaultName: t("tool.images") }}
          onAgain={() => setStep(2)}
          onHome={onHome}
        />
      )}
    </Stepper>
  );
}
