import { useEffect, useState } from "react";
import { useBridgeStatus } from "../daemon";
import { t } from "../i18n";
import { Button, Card, Field, StatusDot } from "../kit";

const TONE = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" } as const;

/** Bağlantılar: the daemon status, automatic pairing (native messaging) and the manual token as fallback. */
export function DaemonView() {
  const status = useBridgeStatus(1500) ?? "unpaired";
  const [token, setToken] = useState("");
  const [port, setPort] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    void chrome.storage.local.get("daemonPort").then((s) => setPort(s.daemonPort ? String(s.daemonPort) : ""));
  }, []);

  async function save() {
    const tk = token.trim();
    if (!/^[a-f0-9]{64}$/.test(tk)) return setErr(t("daemon.badToken"));
    const p = port.trim() ? Number(port) : undefined;
    if (p !== undefined && !(Number.isInteger(p) && p > 0 && p < 65536)) return setErr(t("daemon.badPort"));
    setErr("");
    setToken("");
    await chrome.storage.local.remove(p === undefined ? ["daemonPort", "autoPairOff"] : "autoPairOff");
    await chrome.storage.local.set({ daemonToken: tk, instance: "chrome", ...(p === undefined ? {} : { daemonPort: p }) });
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
    <Card title={t("more.connections")}>
      <p className="row">
        <StatusDot tone={TONE[status]} label={t(`daemon.${status}` as const)} />
        <span>{t(`daemon.${status}` as const)}</span>
      </p>
      <p className="muted">{t("daemon.about")}</p>
      <Button variant="primary" icon="plug" onClick={() => void auto()}>
        {t("daemon.auto")}
      </Button>
      <p className="muted">
        {t("daemon.autoHow")} <code>node daemon/dist/cli.mjs install-native</code>
      </p>
      <details className="manual">
        <summary>{t("daemon.manual")}</summary>
        <p className="muted">
          {t("daemon.manualHow")} <code>node daemon/dist/cli.mjs token</code>
        </p>
        <Field label={t("daemon.token")}>
          <input className="input mono" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
        </Field>
        <Field label={t("daemon.port")}>
          <input className="input" type="number" placeholder="7878" value={port} onChange={(e) => setPort(e.target.value)} />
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
      {status !== "unpaired" && (
        <Button variant="ghost" onClick={() => void chrome.storage.local.set({ autoPairOff: true }).then(() => chrome.storage.local.remove(["daemonToken"]))}>
          {t("daemon.unpair")}
        </Button>
      )}
    </Card>
  );
}
