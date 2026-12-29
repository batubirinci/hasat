import { useEffect, useState } from "react";
import { DEFAULT_PORT } from "@hasat/shared";
import { daemonCall, useBridgeStatus } from "../daemon";
import { t } from "../i18n";
import { Icon } from "../icons";
import { Button, Card, Chip, Field, StatusDot } from "../kit";
import { errMsg } from "../shared";

const TONE = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" } as const;
/** daemon_info's answer: names and types only — the daemon never sends a sink's URL, secret or key file, nor the proxy. */
type Info = { sinks: { name: string; type: string }[]; proxy: boolean };
type SinkType = "webhook" | "csv" | "json" | "jsonl" | "xlsx" | "sqlite" | "sheets" | "postgres";
type SinkTestResult = { ok: boolean; detail: string; status?: number };

const SINK_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Bağlantılar: the daemon (status, port, automatic pairing, the manual token as fallback, unpair), its sinks and the headless proxy. */
export function Connections() {
  const status = useBridgeStatus() ?? "unpaired";
  const [token, setToken] = useState("");
  const [port, setPort] = useState(""); // the manual form's
  const [stored, setStored] = useState(""); // the port in use, as shown
  const [info, setInfo] = useState<Info | null>(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

  // No-code Sink Wizard state (secrets never leave this form except straight to local daemon config.json)
  const [wizardOpen, setWizardOpen] = useState(false);
  const [sinkName, setSinkName] = useState("");
  const [sinkType, setSinkType] = useState<SinkType>("webhook");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [saFile, setSaFile] = useState("");
  const [spreadsheetId, setSpreadsheetId] = useState("");
  const [sheetName, setSheetName] = useState("Sheet1");
  const [pgUrl, setPgUrl] = useState("");
  const [pgTable, setPgTable] = useState("");
  const [sinkBusy, setSinkBusy] = useState(false);
  const [sinkMsg, setSinkMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [testingName, setTestingName] = useState<string | null>(null);

  useEffect(() => {
    void chrome.storage.local.get("daemonPort").then((s) => setStored(s.daemonPort ? String(s.daemonPort) : ""));
  }, [status]);
  useEffect(() => {
    if (status === "connected")
      daemonCall<Info>("daemon_info").then(
        (i) => (setInfo(i), setErr("")),
        (e: unknown) => setErr(errMsg(e)),
      );
    else setInfo(null);
  }, [status]);

  async function save() {
    const tk = token.trim();
    setNote("");
    if (!/^[a-f0-9]{64}$/.test(tk)) return setErr(t("daemon.badToken"));
    const p = port.trim() ? Number(port) : undefined;
    if (p !== undefined && !(Number.isInteger(p) && p > 0 && p < 65536)) return setErr(t("daemon.badPort"));
    setErr("");
    setToken("");
    await chrome.storage.local.remove(p === undefined ? ["daemonPort", "autoPairOff"] : "autoPairOff");
    await chrome.storage.local.set({ daemonToken: tk, instance: "chrome", ...(p === undefined ? {} : { daemonPort: p }) });
    setStored(p === undefined ? "" : String(p));
    setNote(t("conn.paired"));
  }

  async function auto() {
    setErr("");
    setNote("");
    await chrome.storage.local.remove("autoPairOff");
    const r: { ok?: boolean } | undefined = await chrome.runtime.sendMessage({ type: "pairNative" }).catch(() => undefined);
    if (r?.ok) setNote(t("daemon.autoOk"));
    else setErr(t("daemon.autoFail"));
  }

  function buildSinkDraft(): Record<string, unknown> {
    if (sinkType === "webhook") {
      return {
        type: "webhook",
        url: webhookUrl.trim(),
        ...(webhookSecret.trim() ? { secret: webhookSecret.trim() } : {}),
      };
    }
    if (sinkType === "sheets") {
      return {
        type: "sheets",
        serviceAccountFile: saFile.trim(),
        spreadsheetId: spreadsheetId.trim(),
        sheet: sheetName.trim() || "Sheet1",
      };
    }
    if (sinkType === "postgres") {
      return {
        type: "postgres",
        url: pgUrl.trim(),
        table: pgTable.trim(),
      };
    }
    return { type: sinkType };
  }

  async function testDraftSink() {
    setSinkBusy(true);
    setSinkMsg(null);
    try {
      const r = await daemonCall<SinkTestResult>("test_sink", { sink: buildSinkDraft() });
      setSinkMsg({ ok: r.ok, text: r.detail });
    } catch (e) {
      setSinkMsg({ ok: false, text: errMsg(e) });
    } finally {
      setSinkBusy(false);
    }
  }

  async function testNamedSink(name: string) {
    setTestingName(name);
    setSinkMsg(null);
    try {
      const r = await daemonCall<SinkTestResult>("test_sink", { name });
      setSinkMsg({ ok: r.ok, text: `${name}: ${r.detail}` });
    } catch (e) {
      setSinkMsg({ ok: false, text: `${name}: ${errMsg(e)}` });
    } finally {
      setTestingName(null);
    }
  }

  async function saveNewSink() {
    const name = sinkName.trim();
    if (!SINK_NAME_RE.test(name)) {
      setSinkMsg({ ok: false, text: t("conn.sinkNeedName") });
      return;
    }
    setSinkBusy(true);
    setSinkMsg(null);
    try {
      const r = await daemonCall<{ ok: boolean; sinks: { name: string; type: string }[] }>("save_sink", {
        name,
        sink: buildSinkDraft(),
      });
      setInfo((prev) => (prev ? { ...prev, sinks: r.sinks } : { sinks: r.sinks, proxy: false }));
      setSinkName("");
      setWebhookUrl("");
      setWebhookSecret("");
      setSaFile("");
      setSpreadsheetId("");
      setPgUrl("");
      setPgTable("");
      setSinkMsg({ ok: true, text: t("conn.sinkSaved", { name }) });
    } catch (e) {
      setSinkMsg({ ok: false, text: errMsg(e) });
    } finally {
      setSinkBusy(false);
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <h1>{t("nav.connections")}</h1>
      </header>
      <Card title={t("conn.daemon")}>
        <p className="row">
          <StatusDot tone={TONE[status]} label={t(`daemon.${status}`)} />
          <span>{t(`daemon.${status}`)}</span>
          <span className="muted mono">127.0.0.1:{stored || DEFAULT_PORT}</span>
        </p>
        <p className="muted">{t("daemon.about")}</p>
        <div className="actions">
          <Button variant="primary" icon="plug" onClick={() => void auto()}>
            {t("daemon.auto")}
          </Button>
          {status !== "unpaired" && (
            <Button variant="ghost" onClick={() => void chrome.storage.local.set({ autoPairOff: true }).then(() => chrome.storage.local.remove(["daemonToken"]))}>
              {t("daemon.unpair")}
            </Button>
          )}
        </div>
        <p className="muted">
          {t("daemon.autoHow")} <code>node daemon/dist/cli.mjs install-native</code>
        </p>
        <details className="manual">
          <summary>
            {t("daemon.manual")}
            <Icon name="chevron" size={14} />
          </summary>
          <p className="muted">
            {t("daemon.manualHow")} <code>node daemon/dist/cli.mjs token</code>
          </p>
          <Field label={t("daemon.token")}>
            <input className="input mono" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
          </Field>
          <Field label={t("daemon.port")}>
            <input className="input" type="number" placeholder={String(DEFAULT_PORT)} value={port} onChange={(e) => setPort(e.target.value)} />
          </Field>
          <Button onClick={() => void save()}>{t("daemon.pair")}</Button>
        </details>
        {err && (
          <p className="error" role="alert">
            {err}
          </p>
        )}
        {note && (
          <p className="muted" role="status">
            {note}
          </p>
        )}
      </Card>
      <Card title={t("conn.sinks")}>
        {!info ? (
          <p className="muted">{t("conn.needDaemon")}</p>
        ) : (
          <>
            {info.sinks.length === 0 ? (
              <p className="muted">
                {t("conn.noSinks")} <code>~/.hasat/config.json</code>
              </p>
            ) : (
              <ul className="sinks">
                {info.sinks.map((s) => (
                  <li key={s.name} className="row">
                    <span className="mono">{s.name}</span>
                    <Chip>{s.type}</Chip>
                    <Button variant="ghost" data-sink-test={s.name} disabled={testingName === s.name} onClick={() => void testNamedSink(s.name)}>
                      {testingName === s.name ? t("conn.sinkTesting") : t("conn.sinkTest")}
                    </Button>
                  </li>
                ))}
              </ul>
            )}

            <div className="actions" style={{ marginTop: 8 }}>
              <Button variant="ghost" data-sink-add-open onClick={() => setWizardOpen((v) => !v)}>
                {wizardOpen ? t("common.cancel") : t("conn.sinkAdd")}
              </Button>
            </div>

            {wizardOpen && (
              <div data-sink-wizard style={{ marginTop: 10, padding: 12, border: "1px solid var(--line)", borderRadius: 8, display: "flex", flexDirection: "column", gap: 8 }}>
                <Field label={t("conn.sinkName")}>
                  <input className="input mono" data-sink-name placeholder="e.g. price_alerts" value={sinkName} onChange={(e) => setSinkName(e.target.value)} />
                </Field>
                <Field label={t("conn.sinkType")}>
                  <select className="input" data-sink-type value={sinkType} onChange={(e) => setSinkType(e.target.value as SinkType)}>
                    <option value="webhook">Webhook (HTTP POST)</option>
                    <option value="csv">CSV (Local file)</option>
                    <option value="json">JSON (Local file)</option>
                    <option value="jsonl">JSONL (Local file)</option>
                    <option value="xlsx">XLSX (Excel)</option>
                    <option value="sqlite">SQLite (.db)</option>
                    <option value="sheets">Google Sheets</option>
                    <option value="postgres">PostgreSQL</option>
                  </select>
                </Field>

                {sinkType === "webhook" && (
                  <>
                    <Field label={t("conn.sinkUrl")}>
                      <input className="input mono" data-sink-url placeholder="https://hooks.example.com/hasat" value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} />
                    </Field>
                    <Field label={t("conn.sinkSecret")}>
                      <input className="input mono" data-sink-secret type="password" autoComplete="off" value={webhookSecret} onChange={(e) => setWebhookSecret(e.target.value)} />
                    </Field>
                  </>
                )}

                {sinkType === "sheets" && (
                  <>
                    <Field label={t("conn.sinkSaFile")}>
                      <input className="input mono" data-sink-sa-file placeholder="/Users/me/.hasat/service-account.json" value={saFile} onChange={(e) => setSaFile(e.target.value)} />
                    </Field>
                    <Field label={t("conn.sinkSpreadsheet")}>
                      <input className="input mono" data-sink-spreadsheet placeholder="1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms" value={spreadsheetId} onChange={(e) => setSpreadsheetId(e.target.value)} />
                    </Field>
                    <Field label={t("conn.sinkSheet")}>
                      <input className="input" data-sink-sheet value={sheetName} onChange={(e) => setSheetName(e.target.value)} />
                    </Field>
                  </>
                )}

                {sinkType === "postgres" && (
                  <>
                    <Field label={t("conn.sinkPgUrl")}>
                      <input className="input mono" data-sink-pg-url type="password" autoComplete="off" placeholder="postgres://user:pass@host:5432/db" value={pgUrl} onChange={(e) => setPgUrl(e.target.value)} />
                    </Field>
                    <Field label={t("conn.sinkPgTable")}>
                      <input className="input mono" data-sink-pg-table placeholder="public.hasat_rows" value={pgTable} onChange={(e) => setPgTable(e.target.value)} />
                    </Field>
                  </>
                )}

                {(sinkType === "csv" || sinkType === "json" || sinkType === "jsonl" || sinkType === "xlsx" || sinkType === "sqlite") && (
                  <p className="muted">{t("conn.sinkLocalNote")}</p>
                )}

                <p className="muted">{t("conn.sinkSecretNote")}</p>

                <div className="actions">
                  <Button variant="ghost" data-sink-test-draft disabled={sinkBusy} onClick={() => void testDraftSink()}>
                    {sinkBusy ? t("conn.sinkTesting") : t("conn.sinkTest")}
                  </Button>
                  <Button variant="primary" data-sink-save disabled={sinkBusy} onClick={() => void saveNewSink()}>
                    {t("conn.sinkSave")}
                  </Button>
                </div>
              </div>
            )}

            {sinkMsg && (
              <p className={sinkMsg.ok ? "muted" : "error"} role={sinkMsg.ok ? "status" : "alert"} style={{ marginTop: 8 }}>
                {sinkMsg.text}
              </p>
            )}
          </>
        )}
        <p className="muted">{t("conn.sinksHow")}</p>
      </Card>
      <Card title={t("conn.proxy")}>
        {!info ? (
          <p className="muted">{t("conn.needDaemon")}</p>
        ) : (
          <p className="row">
            <StatusDot tone={info.proxy ? "ok" : "neutral"} label={info.proxy ? t("conn.proxyOn") : t("conn.proxyOff")} />
            <span>{info.proxy ? t("conn.proxyOn") : t("conn.proxyOff")}</span>
          </p>
        )}
      </Card>
    </div>
  );
}
