import { useEffect, useState } from "react";

const TEXT: Record<string, string> = {
  connected: "Connected to the local daemon",
  connecting: "Daemon not reachable — retrying",
  unauthorized: "Token rejected or daemon not trusted — paste the current token",
  unpaired: "Not paired",
};
const COLOR: Record<string, string> = { connected: "var(--accent)", unauthorized: "var(--danger)" };

export function DaemonView() {
  const [status, setStatus] = useState("unpaired");
  const [token, setToken] = useState("");
  const [port, setPort] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

  const tick = () =>
    chrome.runtime
      .sendMessage({ type: "bridgeStatus" })
      .then((r: { status?: string } | undefined) => setStatus(r?.status ?? "unpaired"))
      .catch(() => {});

  useEffect(() => {
    tick();
    const i = setInterval(tick, 1500);
    void chrome.storage.local.get("daemonPort").then((s) => setPort(s.daemonPort ? String(s.daemonPort) : ""));
    return () => clearInterval(i);
  }, []);

  async function save() {
    const t = token.trim();
    if (!/^[a-f0-9]{64}$/.test(t)) return setErr("The token is 64 hex characters — run `node daemon/dist/cli.mjs token` in the scraper61 folder.");
    const p = port.trim() ? Number(port) : undefined;
    if (p !== undefined && !(Number.isInteger(p) && p > 0 && p < 65536)) return setErr("Port must be 1–65535.");
    setErr("");
    setToken("");
    await chrome.storage.local.remove(p === undefined ? ["daemonPort", "autoPairOff"] : "autoPairOff");
    await chrome.storage.local.set({ daemonToken: t, instance: "chrome", ...(p === undefined ? {} : { daemonPort: p }) });
  }

  async function auto() {
    setErr("");
    setNote("");
    await chrome.storage.local.remove("autoPairOff");
    const r: { ok?: boolean } | undefined = await chrome.runtime.sendMessage({ type: "pairNative" }).catch(() => undefined);
    void tick(); // the worker reconnected with the host's token: the dot above shows whether the daemon accepts it
    if (r?.ok) setNote("Got the token and port from the native host.");
    else setErr("No answer from the native host — run `node daemon/dist/cli.mjs install-native` in the scraper61 folder, then reload the extension.");
  }

  return (
    <div className="card">
      <h3>Daemon</h3>
      <div className="row">
        <span style={{ width: 8, height: 8, borderRadius: "50%", display: "inline-block", background: COLOR[status] ?? "var(--muted)" }} />
        {TEXT[status] ?? status}
      </div>
      <p className="muted">
        The daemon lets AI agents (MCP) drive scraper61 in this browser. 1 · In the scraper61 folder, start it with{" "}
        <code>node daemon/dist/cli.mjs daemon</code> (MCP clients start it automatically). 2 · Run <code>node daemon/dist/cli.mjs token</code> there and
        paste the token here.
      </p>
      <p className="muted">
        Or pair automatically: in the scraper61 folder run <code>node daemon/dist/cli.mjs install-native</code> once, then reload the extension.
      </p>
      <button onClick={() => void auto()}>Pair automatically</button>
      <input type="password" placeholder="Pairing token" value={token} onChange={(e) => setToken(e.target.value)} />
      <input type="number" placeholder="Port (default 7878)" value={port} onChange={(e) => setPort(e.target.value)} />
      {err && <div className="error">{err}</div>}
      {note && <div className="muted">{note}</div>}
      <button className="primary" onClick={() => void save()}>
        Pair
      </button>
      {status !== "unpaired" && <button onClick={() => void chrome.storage.local.set({ autoPairOff: true }).then(() => chrome.storage.local.remove(["daemonToken"]))}>Unpair</button>}
    </div>
  );
}
