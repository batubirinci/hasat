import { useEffect, useState } from "react";
import type { BridgeStatus } from "../../sw/bridge";
import { t } from "../i18n";
import { Button, Logo, type Tone } from "../kit";
import { openMasa } from "../shared";

const TONE: Record<BridgeStatus, Tone> = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" };

/** The service worker's daemon bridge status, polled (it changes without an event the panel could listen to). */
export function useBridgeStatus(everyMs = 2000): BridgeStatus {
  const [status, setStatus] = useState<BridgeStatus>("unpaired");
  useEffect(() => {
    const tick = () =>
      chrome.runtime
        .sendMessage({ type: "bridgeStatus" })
        .then((r: { status?: BridgeStatus } | undefined) => setStatus(r?.status ?? "unpaired"))
        .catch(() => {});
    void tick();
    const i = setInterval(tick, everyMs);
    return () => clearInterval(i);
  }, [everyMs]);
  return status;
}

/** Monogram + wordmark, the daemon dot (opens Bağlantılar), "Masa", and — until milestone C moves them to the masa — "Diğer" (recipes, connection, settings). */
export function Header({ locked, onConnections, onMore }: { locked: boolean; onConnections: () => void; onMore: () => void }) {
  const status = useBridgeStatus();
  const label = t(`daemon.${status}` as const);
  return (
    <header className="ph">
      <div className="brand">
        <Logo size={26} />
        <span className="wordmark">hasat</span>
      </div>
      <div className="ph-actions">
        <button type="button" className="btn btn-ghost btn-icon" aria-label={label} title={label} disabled={locked} onClick={onConnections}>
          <span className={`dot tone-${TONE[status]}`} aria-hidden="true" />
        </button>
        <Button icon="masa" onClick={() => void openMasa()}>
          {t("header.masa")}
        </Button>
        <Button variant="ghost" icon="more" label={t("header.more")} disabled={locked} onClick={onMore} />
      </div>
    </header>
  );
}
