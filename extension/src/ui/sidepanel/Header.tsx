import type { BridgeStatus } from "../../sw/bridge";
import { useBridgeStatus } from "../daemon";
import { t } from "../i18n";
import { Button, Logo, type Tone } from "../kit";
import { openMasa } from "../shared";

const TONE: Record<BridgeStatus, Tone> = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" };

/** Monogram + wordmark, the daemon dot (opens Bağlantılar), "Masa", and — until milestone C moves them to the masa — "Diğer" (recipes, connection, settings). */
export function Header({ locked, onConnections, onMore }: { locked: boolean; onConnections: () => void; onMore: () => void }) {
  const status = useBridgeStatus() ?? "unpaired";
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
