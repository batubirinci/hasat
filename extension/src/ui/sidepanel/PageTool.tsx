import { useEffect, useRef, useState, type ReactNode } from "react";
import { cellText, DEFAULT_OPTIONS, type DetailsStep, type Field, type PreAction } from "@hasat/shared";
import { columnsOf } from "../../core/arrange";
import { unique } from "../../core/fields";
import { usePanelIndex } from "../usePanelIndex";
import { getRows } from "../../db";
import type { PickedField } from "../../messages";
import { FieldChips } from "../edit";
import { t } from "../i18n";
import { Button, Card, Field as FieldRow, FileButton, Select, Toggle } from "../kit";
import { Stepper, useStepper } from "../kit/Stepper";
import { activeTab, cancelPick, errMsg, pick } from "../shared";
import { PreActionsCard } from "./PreActionsCard";
import { RunStep, type ToolProps } from "./RunStep";
import { fetchSitemapUrls, parseSitemapXml, SitemapTree, type FetchSitemapResult } from "./SitemapTree";
import type { RecipeDraft } from "../SaveRecipe";

const URL_RE = /https?:\/\/[^\s"'<>,]+/g;
export const parseUrls = (s: string) => [...new Set((s.match(URL_RE) ?? []).map((u) => u.replace(/[).,;:'"]+$/, "")))];

/** Extracts up to `max` HTTP(S) URLs from a sitemap XML body (`<loc>...</loc>`). */
export function parseSitemapLocs(xml: string, max = 200): string[] {
  return parseSitemapXml(xml, max).locs;
}

/** The URL list of a tool's Seç step: one per line, from a CSV / text file, or from /sitemap.xml. */
export function UrlsCard({ text, setText, count, children }: { text: string; setText: (s: string) => void; count: number; children?: ReactNode }) {
  const [smBusy, setSmBusy] = useState(false);
  const [smErr, setSmErr] = useState("");
  const [smData, setSmData] = useState<FetchSitemapResult | null>(null);
  async function fromSitemap() {
    setSmErr("");
    setSmBusy(true);
    try {
      const at = await activeTab();
      const origin = new URL(at.url!).origin;
      const res = await fetchSitemapUrls(origin);
      if (!res.urls.length) {
        setSmData(null);
        setSmErr(t("urls.sitemapEmpty"));
      } else {
        setSmData(res);
      }
    } catch (e) {
      setSmErr(errMsg(e));
    } finally {
      setSmBusy(false);
    }
  }
  return (
    <Card title={t("urls.title")} actions={<span className="muted">{t("urls.count", { count })}</span>}>
      <textarea className="input mono" rows={5} aria-label={t("urls.title")} placeholder={t("urls.placeholder")} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="actions">
        <FileButton accept=".csv,.txt" onFile={(f) => void f.text().then((s) => setText(parseUrls(s).join("\n")))}>
          {t("urls.file")}
        </FileButton>
        <Button variant="ghost" disabled={smBusy} onClick={() => void fromSitemap()}>
          {smBusy ? t("urls.sitemapLoading") : t("urls.sitemap")}
        </Button>
      </div>
      {smErr && (
        <p className="error" role="alert">
          {smErr}
        </p>
      )}
      {smData && (
        <SitemapTree
          urls={smData.urls}
          subSitemaps={smData.subSitemaps}
          truncated={smData.truncated}
          onImport={(picked) => {
            setText(picked.join("\n"));
            setSmData(null);
          }}
          onClose={() => setSmData(null)}
        />
      )}
      {children}
    </Card>
  );
}

export function PageTool({ run, onRun, onStop, onHome }: ToolProps) {
  const running = !!run?.running;
  const [step, setStep, back] = useStepper(onHome, running);
  const [text, setText] = useState("");
  const index=usePanelIndex();
  const tables=(index.tables??[]).filter(x=>x.rowCount>0).sort((a,b)=>b.createdAt-a.createdAt);
  const [source, setSource] = useState<{ id: number; columns: string[] } | null>(null);
  const [auto, setAuto] = useState(true);
  const [meta, setMeta] = useState(false);
  const [phone, setPhone] = useState(false);
  const [fields, setFields] = useState<Field[]>([]);
  const [concurrency, setConcurrency] = useState(DEFAULT_OPTIONS.concurrency);
  const [delayMs, setDelayMs] = useState(DEFAULT_OPTIONS.delayMs);
  const [clean, setClean] = useState(true);
  const [preActions, setPreActions] = useState<PreAction[]>([]);
  const [hint, setHint] = useState("");
  const [pending, setPending] = useState<number | null>(null); // tab id of a pick in progress
  const [err, setErr] = useState("");
  const pendingRef = useRef<number | null>(null);
  pendingRef.current = pending;
  useEffect(() => () => void (pendingRef.current !== null && cancelPick(pendingRef.current)), []); // leaving the tool must not leave the overlay on the page

  const urls = parseUrls(text);

  async function useColumn(id: number, col: string) {
    setErr("");
    try {
      const rows = await getRows(id);
      setText(rows.map((r) => r[col]).filter(Boolean).join("\n"));
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  async function chooseTable(id: number) {
    setErr("");
    try {
      const rows = await getRows(id);
      const cols = columnsOf(rows).filter((c) => rows.some((r) => /^https?:\/\//.test(cellText(r[c]))));
      setSource({ id, columns: cols });
      if (cols.length === 1) await useColumn(id, cols[0]);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  async function selectField() {
    setErr("");
    try {
      const at = await activeTab();
      setPending(at.id);
      setHint(t("pages.pickHint"));
      const p = await pick<PickedField>(at.id, "field");
      setFields((cur) => {
        const used = new Set(cur.map((f) => f.name));
        return [...cur, ...p.fields.map((f) => ({ ...f, name: unique(f.name, used) }))];
      });
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setPending(null);
      setHint("");
    }
  }

  const steps: DetailsStep[] = [];
  if (fields.length) steps.push({ kind: "elements", fields });
  if (auto) steps.push({ kind: "action", action: "json_ld" });
  if (meta) steps.push({ kind: "action", action: "page_metadata" });
  if (phone) steps.push({ kind: "action", action: "phone" });
  const ready = urls.length > 0 && steps.length > 0;

  function start() {
    const host = URL.canParse(urls[0]) ? new URL(urls[0]).hostname : "";
    setStep(3);
    onRun({ kind: "details", title: host ? `${t("tool.pages")} · ${host}` : t("tool.pages"), url: urls[0], urls, steps, options: { ...DEFAULT_OPTIONS, concurrency, delayMs }, clean, ...(preActions.length ? { preActions } : {}) });
  }

  const draft = (): RecipeDraft => ({ mode: "details", start: { urls }, details: { steps }, options: { ...DEFAULT_OPTIONS, concurrency, delayMs }, ...(clean ? {} : { cleaning: false as const }), ...(preActions.length ? { preActions } : {}) });
  const error = err && (
    <p className="error" role="alert">
      {err}
    </p>
  );

  return (
    <Stepper title={t("tool.pages")} step={step} running={running} onBack={back}>
      {step === 1 && (
        <>
          <p className="muted">{t("pages.intro")}</p>
          <UrlsCard text={text} setText={setText} count={urls.length}>
            {index.unavailable && <p role="alert">{t("workspace.pendingView")}</p>}
            {tables.length > 0 && (
              <FieldRow label={t("pages.fromRun")}>
                <Select
                  value={source ? String(source.id) : ""}
                  options={[{ value: "", label: t("pages.chooseRun") }, ...tables.map((x) => ({ value: String(x.id), label: `${x.name} · ${t("home.rows", { count: x.rowCount })}` }))]}
                  onChange={(v) => v && void chooseTable(Number(v))}
                />
              </FieldRow>
            )}
            {index.tables && source && source.columns.length > 1 && (
              <FieldRow label={t("pages.urlColumn")}>
                <select key={source.id} className="input" defaultValue="" onChange={(e) => e.target.value && void useColumn(source.id, e.target.value)}>
                  <option value="">{t("pages.chooseColumn")}</option>
                  {source.columns.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </FieldRow>
            )}
            {index.tables && source && source.columns.length === 0 && <p className="error">{t("pages.noUrlColumn")}</p>}
          </UrlsCard>
          {error}
          <div className="actions">
            <Button variant="primary" icon="next" disabled={!urls.length} onClick={() => setStep(2)}>
              {t("common.next")}
            </Button>
          </div>
        </>
      )}
      {step === 2 && (
        <>
          <Card title={t("card.fields")}>
            <Toggle label={t("pages.auto")} checked={auto} onChange={setAuto} />
            <Toggle label={t("pages.meta")} checked={meta} onChange={setMeta} />
            <Toggle label={t("pages.phone")} checked={phone} onChange={setPhone} />
            <Button icon="pick" disabled={pending !== null} onClick={() => void selectField()}>
              {t("pages.pick")}
            </Button>
            {hint && (
              <p className="muted" role="status">
                {hint}
              </p>
            )}
            {pending !== null && (
              <Button variant="ghost" onClick={() => void cancelPick(pending)}>
                {t("common.cancelPick")}
              </Button>
            )}
            {fields.length > 0 && <FieldChips items={fields} onChange={setFields} />}
          </Card>
          <PreActionsCard actions={preActions} onChange={setPreActions} />
          <Card title={t("card.options")}>
            <FieldRow label={t("opt.parallel")}>
              <input className="input" type="number" min={1} max={10} value={concurrency} onChange={(e) => setConcurrency(Math.min(10, Math.max(1, Number(e.target.value) || 1)))} />
            </FieldRow>
            <FieldRow label={t("opt.delay")}>
              <input className="input" type="number" min={0} max={10000} step={100} value={delayMs} onChange={(e) => setDelayMs(Math.min(10000, Math.max(0, Number(e.target.value) || 0)))} />
            </FieldRow>
            <Toggle label={t("opt.clean")} checked={clean} onChange={setClean} />
          </Card>
          {error}
          <div className="actions">
            <Button variant="primary" icon="next" disabled={!ready || running} onClick={start}>
              {t("run.startCount", { count: urls.length })}
            </Button>
          </div>
        </>
      )}
      {step === 3 && <RunStep run={run} onStop={onStop} recipe={{ draft, columns: ["_url", ...fields.map((f) => f.name)], defaultName: t("tool.pages") }} onAgain={() => setStep(2)} onHome={onHome} />}
    </Stepper>
  );
}
