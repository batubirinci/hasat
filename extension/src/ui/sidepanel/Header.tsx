import type { BridgeStatus } from "../../sw/bridge";
import { useBridgeStatus } from "../daemon";
import { t } from "../i18n";
import { Button, Logo, type Tone } from "../kit";
import { openMasa } from "../shared";

const TONE: Record<BridgeStatus, Tone> = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" };

/** Monogram + wordmark, the daemon dot (opens the masa's Bağlantılar) and "Masa". */
export function Header() {
  const status = useBridgeStatus() ?? "unpaired";
  const label = t(`daemon.${status}` as const);
  return (
    <header className="ph">
      <div className="brand">
        <Logo size={26} />
        <span className="wordmark">hasat</span>
      </div>
      <div className="ph-actions">
        <button type="button" className="btn btn-ghost btn-icon" aria-label={label} title={label} onClick={() => void openMasa({ page: "connections" })}>
          <span className={`dot tone-${TONE[status]}`} aria-hidden="true" />
        </button>
        <Button icon="masa" onClick={() => void openMasa()}>
          {t("header.masa")}
        </Button>
      </div>
    </header>
  );
}
