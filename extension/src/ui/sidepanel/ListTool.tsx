import { useEffect, useRef, useState } from "react";
import { DEFAULT_OPTIONS, type Field, type PaginationMethod, type PreAction, type SelectorSet } from "@hasat/shared";
import type { PickedButton, PickedList } from "../../messages";
import { t } from "../i18n";
import { Button, Card, Field as FieldRow, Toggle } from "../kit";
import { Stepper, useStepper } from "../kit/Stepper";
import { activeTab, cancelPick, errMsg, pick, toContent, type ActiveTab } from "../shared";
import { PreActionsCard } from "./PreActionsCard";
import { PreviewGrid } from "./PreviewGrid";
import { RunStep, type ToolProps } from "./RunStep";
import type { RecipeDraft } from "../SaveRecipe";

/** A picked field plus the name it had when picked (the key of the sample rows). */
type Edited = Field & { from: string };

const METHODS: PaginationMethod[] = ["none", "scroll", "navigate", "click_button"];

export function ListTool({ run, onRun, onStop, onHome, autoSelect }: ToolProps) {
  const running = !!run?.running;
  const [step, setStep, back] = useStepper(onHome, running);
  const [tab, setTab] = useState<ActiveTab | null>(null);
  const [list, setList] = useState<PickedList | null>(null);
  const [fields, setFields] = useState<Edited[]>([]); // editable copy of list.list.fields; reset on every pick
  const [method, setMethod] = useState<PaginationMethod>("none");
  const [next, setNext] = useState<PickedButton | null>(null);
  const [maxItems, setMaxItems] = useState("");
  const [clean, setClean] = useState(true);
  const [preActions, setPreActions] = useState<PreAction[]>([]);
  const [hint, setHint] = useState("");
  const [pending, setPending] = useState<number | null>(null); // tab id of a pick in progress
  const [err, setErr] = useState("");
  const pendingRef = useRef<number | null>(null);
  pendingRef.current = pending;
  useEffect(() => () => void (pendingRef.current !== null && cancelPick(pendingRef.current)), []); // leaving the tool must not leave the overlay on the page
  useEffect(() => {
    if (!autoSelect) return;
    let alive = true;
    (async () => {
      try {
        const at = await activeTab();
        const p = await toContent<PickedList | { error: string }>(at.id, { cmd: "pickBestList" });
        if (!alive || !p || "error" in p) return;
        setTab(at);
        setList(p);
        setFields(p.list.fields.map((f) => ({ ...f, from: f.name })));
        setNext(null);
        setStep(2);
      } catch {
        // Fall back quietly to manual Step 1 selection
      }
    })();
    return () => {
      alive = false;
    };
  }, [autoSelect]);

  async function selectList() {
    setErr("");
    try {
      const at = await activeTab();
      setTab(at);
      setPending(at.id);
      setHint(t("list.pickHint"));
      const p = await pick<PickedList>(at.id, "list");
      setList(p);
      setFields(p.list.fields.map((f) => ({ ...f, from: f.name })));
      setNext(null);
      setStep(2);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setPending(null);
      setHint("");
    }
  }

  async function selectNext() {
    setErr("");
    try {
      const at = tab ?? (await activeTab());
      setPending(at.id);
      setHint(t("list.nextHint"));
      setNext(await pick<PickedButton>(at.id, "button"));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setPending(null);
      setHint("");
    }
  }

  const needsNext = method === "navigate" || method === "click_button";
  const ready = !!list && !!tab && fields.length > 0 && (!needsNext || !!next);

  const nextSel: SelectorSet | undefined = needsNext ? next?.selector : undefined;
  const options = { ...DEFAULT_OPTIONS, maxItems: Number(maxItems) > 0 ? Math.floor(Number(maxItems)) || undefined : undefined };
  const picked = () => (list ? { ...list.list, fields: fields.map(({ from: _, ...f }) => f) } : null);

  function start() {
    const l = picked();
    if (!l || !tab) return;
    setStep(3);
    onRun({ kind: "list", title: tab.title || t("tool.list"), url: tab.url ?? "", tabId: tab.id, list: l, pagination: { method, next: nextSel }, options, clean, ...(preActions.length ? { preActions } : {}) });
  }

  /** The same extraction as a recipe: the picked list and next button as is. */
  function draft(): RecipeDraft | null {
    const l = picked();
    if (!l || !tab?.url) return null;
    return { mode: "list", start: { urls: [tab.url] }, list: l, pagination: { method, next: nextSel }, options, ...(clean ? {} : { cleaning: false as const }), ...(preActions.length ? { preActions } : {}) };
  }

  const picking = (
    <>
      {hint && step !== 1 && (
        <p className="muted" role="status">
          {hint}
        </p>
      )}
      {pending !== null && (
        <Button variant="ghost" onClick={() => void cancelPick(pending)}>
          {t("common.cancelPick")}
        </Button>
      )}
      {err && (
        <p className="error" role="alert">
          {err}
        </p>
      )}
    </>
  );

  return (
    <Stepper title={t("tool.list")} step={step} running={running} onBack={back}>
      {step === 1 && (
        <Card>
          {hint ? <p className="muted" role="status">{hint}</p> : <p>{t("list.intro")}</p>}
          <Button variant="primary" icon="pick" disabled={pending !== null} onClick={() => void selectList()}>
            {list ? t("list.repick") : t("list.pick")}
          </Button>
          {list && pending === null && (
            <Button icon="next" onClick={() => setStep(2)}>
              {t("common.next")}
            </Button>
          )}
          {picking}
        </Card>
      )}
      {step === 2 && list && (
        <>
          <Card title={t("card.fields")} actions={<span className="muted">{t("list.counts", { items: list.count, fields: fields.length })}</span>}>
            <PreviewGrid cols={fields} rows={list.sample} onCols={setFields} />
            <p className="muted">{t("chips.hint")}</p>
          </Card>
          <Card title={t("card.paging")}>
            <div className="choices" role="radiogroup" aria-label={t("card.paging")}>
              {METHODS.map((m) => (
                <label key={m} className="choice">
                  <input type="radio" name="paging" checked={method === m} onChange={() => setMethod(m)} />
                  <span>
                    <b>{t(`paging.${m}` as const)}</b>
                    <span className="muted">{t(`paging.${m}.hint` as const)}</span>
                  </span>
                </label>
              ))}
            </div>
            {needsNext && (
              <Button icon="pick" disabled={pending !== null} onClick={() => void selectNext()}>
                {next ? t("list.nextPicked", { text: next.text }) : t("list.pickNext")}
              </Button>
            )}
          </Card>
          <PreActionsCard actions={preActions} onChange={setPreActions} />
          <Card title={t("card.options")}>
            <FieldRow label={t("opt.maxItems")}>
              <input className="input" type="number" min={1} placeholder={t("opt.noLimit")} value={maxItems} onChange={(e) => setMaxItems(e.target.value)} />
            </FieldRow>
            <Toggle label={t("opt.clean")} checked={clean} onChange={setClean} />
          </Card>
          {picking}
          <div className="actions">
            <Button variant="primary" icon="next" disabled={!ready || running} onClick={start}>
              {t("run.start")}
            </Button>
          </div>
        </>
      )}
      {step === 3 && <RunStep run={run} onStop={onStop} recipe={{ draft, columns: fields.map((f) => f.name), defaultName: tab?.title || t("tool.list") }} onAgain={() => setStep(2)} onHome={onHome} />}
    </Stepper>
  );
}
