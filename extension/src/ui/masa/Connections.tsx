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

/** Bağlantılar: the daemon (status, port, automatic pairing, the manual token as fallback, unpair), its sinks and the headless proxy. */
export function Connections() {
  const status = useBridgeStatus() ?? "unpaired";
  const [token, setToken] = useState("");
  const [port, setPort] = useState(""); // the manual form's
  const [stored, setStored] = useState(""); // the port in use, as shown
  const [info, setInfo] = useState<Info | null>(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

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
        ) : info.sinks.length === 0 ? (
          <p className="muted">
            {t("conn.noSinks")} <code>~/.hasat/config.json</code>
          </p>
        ) : (
          <ul className="sinks">
            {info.sinks.map((s) => (
              <li key={s.name} className="row">
                <span className="mono">{s.name}</span>
                <Chip>{s.type}</Chip>
              </li>
            ))}
          </ul>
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
