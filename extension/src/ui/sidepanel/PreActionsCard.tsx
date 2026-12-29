import { useEffect, useRef, useState } from "react";
import type { PreAction } from "@hasat/shared";
import { isDestructiveLabel } from "../../core/preactions";
import type { PickedButton } from "../../messages";
import { t } from "../i18n";
import { Button, Card, Field as FieldRow } from "../kit";
import { activeTab, cancelPick, errMsg, pick } from "../shared";

const MAX_ACTIONS = 3;

export type PreActionPicker = () => Promise<PickedButton>;

/** Safe pre-extraction actions card (click / wait_for / scroll_to, max 3 steps) for ListTool and PageTool. */
export function PreActionsCard({
  actions,
  onChange,
  pickElement,
}: {
  actions: PreAction[];
  onChange: (next: PreAction[]) => void;
  /** Optional test/override hook for the in-page picker; defaults to activeTab() + pick("button"). */
  pickElement?: PreActionPicker;
}) {
  const [kind, setKind] = useState<PreAction["kind"]>("click");
  const [css, setCss] = useState("");
  const [timeoutMs, setTimeoutMs] = useState("3000");
  const [pendingTab, setPendingTab] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");

  const pendingRef = useRef<number | null>(null);
  pendingRef.current = pendingTab;
  useEffect(() => () => void (pendingRef.current !== null && cancelPick(pendingRef.current)), []);

  const full = actions.length >= MAX_ACTIONS;
  const trimmed = css.trim();

  function add() {
    if (full || !trimmed) return;
    setErr("");
    setNote("");
    if (kind === "click" && isDestructiveLabel(trimmed)) {
      setErr(t("preActions.destructiveBlocked"));
      return;
    }
    const ms = Math.max(100, Math.min(10_000, Math.floor(Number(timeoutMs) || 3000)));
    const next: PreAction = kind === "wait_for" ? { kind: "wait_for", css: trimmed, timeoutMs: ms } : { kind, css: trimmed };
    onChange([...actions, next]);
    setCss("");
  }

  async function pickFromPage() {
    if (full || picking) return;
    setErr("");
    setNote("");
    setPicking(true);
    try {
      let picked: PickedButton;
      if (pickElement) {
        picked = await pickElement();
      } else {
        const tab = await activeTab();
        setPendingTab(tab.id);
        picked = await pick<PickedButton>(tab.id, "button");
      }
      const pickedCss = picked.selector.candidates.find((c) => c.type === "css")?.value ?? "";
      const blocked = picked.destructive || isDestructiveLabel(`${picked.text} ${pickedCss}`);
      if (blocked) {
        setErr(t("preActions.destructiveBlocked"));
        return;
      }
      if (!pickedCss) {
        setErr(t("err.pickCancelled"));
        return;
      }
      setCss(pickedCss);
      setNote(t("preActions.picked", { css: pickedCss }));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setPendingTab(null);
      setPicking(false);
    }
  }

  function remove(idx: number) {
    onChange(actions.filter((_, i) => i !== idx));
  }

  return (
    <Card title={t("preActions.title")} actions={<span className="muted">{t("preActions.count", { count: actions.length, max: MAX_ACTIONS })}</span>}>
      <p className="muted">{t("preActions.hint")}</p>
      {actions.length > 0 && (
        <ul className="diff-list" style={{ marginBottom: 8 }}>
          {actions.map((a, i) => (
            <li key={`${a.kind}-${a.css}-${i}`} style={{ display: "flex", alignItems: "center", gap: 6, justifyContent: "space-between" }}>
              <span className="mono ellipsis" title={a.css}>
                {t(`preActions.kind.${a.kind}` as const)} · {a.css}
                {a.kind === "wait_for" && a.timeoutMs ? ` (${a.timeoutMs}ms)` : ""}
              </span>
              <button
                type="button"
                className="btn btn-ghost"
                data-remove-preaction={i}
                aria-label={t("common.delete")}
                onClick={() => remove(i)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <FieldRow label={t("preActions.stepKind")}>
          <select className="input" data-preaction-kind value={kind} disabled={full} onChange={(e) => setKind(e.target.value as PreAction["kind"])}>
            <option value="click">{t("preActions.kind.click")}</option>
            <option value="wait_for">{t("preActions.kind.wait_for")}</option>
            <option value="scroll_to">{t("preActions.kind.scroll_to")}</option>
          </select>
        </FieldRow>
        <FieldRow label={t("preActions.css")}>
          <input
            className="input mono"
            data-preaction-css
            placeholder={t("preActions.cssPlaceholder")}
            value={css}
            disabled={full}
            onChange={(e) => {
              setCss(e.target.value);
              if (err) setErr("");
            }}
            onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), add())}
          />
        </FieldRow>
        {kind === "wait_for" && (
          <FieldRow label={t("preActions.timeoutMs")}>
            <input
              className="input"
              type="number"
              min={100}
              max={10000}
              step={100}
              value={timeoutMs}
              disabled={full}
              onChange={(e) => setTimeoutMs(e.target.value)}
            />
          </FieldRow>
        )}
        <div className="actions">
          <Button icon="pick" variant="ghost" data-preaction-pick disabled={full || picking} onClick={() => void pickFromPage()}>
            {t("preActions.pick")}
          </Button>
          <button type="button" className="btn btn-ghost" data-preaction-add disabled={full || !trimmed} onClick={add}>
            {t("preActions.add")}
          </button>
          {pendingTab !== null && (
            <Button variant="ghost" onClick={() => void cancelPick(pendingTab)}>
              {t("common.cancelPick")}
            </Button>
          )}
        </div>
        {picking && (
          <p className="muted" role="status">
            {t("preActions.pickHint")}
          </p>
        )}
        {note && !picking && (
          <p className="muted mono ellipsis" role="status" title={note}>
            {note}
          </p>
        )}
        {err && (
          <p className="error" role="alert">
            {err}
          </p>
        )}
      </div>
    </Card>
  );
}
