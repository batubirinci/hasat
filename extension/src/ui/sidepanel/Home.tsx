import { useEffect, useState } from "react";
import { shopifyInfo, type ShopInfo } from "../../core/shopify";
import { usePanelIndex } from "../usePanelIndex";
import { type TableMeta } from "../../db";
import type { PageFacts } from "../../messages";
import { t } from "../i18n";
import { Icon, type IconName } from "../icons";
import { Button, Card, EmptyState, STATUS_TONE, StatusDot } from "../kit";
import { openMasa, toContent } from "../shared";
import { suggest, type Probes, type Suggestion } from "./probe";

export type ToolId = "list" | "pages" | "contacts" | "text" | "images" | "shopify" | "maps";
export const TOOLS: { id: ToolId; icon: IconName }[] = [
  { id: "list", icon: "list" },
  { id: "pages", icon: "pages" },
  { id: "contacts", icon: "contacts" },
  { id: "text", icon: "text" },
  { id: "images", icon: "images" },
  { id: "shopify", icon: "shopify" },
  { id: "maps", icon: "maps" },
];

// per panel session: a store is asked once per origin. A failed or aborted (late) check is dropped, so the next probe asks
// again — shopifyInfo answers null when its fetch was aborted, which must not be kept as "not a store".
const shops = new Map<string, Promise<ShopInfo | null>>();
export const liveProbes = (tabId: number): Probes => ({
  shopify(origin, signal) {
    let p = shops.get(origin);
    if (!p) {
      p = shopifyInfo(origin, signal).then(
        (r) => (signal.aborted && shops.delete(origin), r),
        (e: unknown) => {
          shops.delete(origin);
          throw e;
        },
      );
      shops.set(origin, p);
    }
    return p;
  },
  async page() {
    const r = await toContent<PageFacts | { error: string }>(tabId, { cmd: "probe" });
    if ("error" in r) throw new Error(r.error);
    return r;
  },
});

/** An update of the active tab that changes what it shows: a finished load, or a new URL (in-page navigation never "completes"). */
export const reprobe = (info: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab): boolean => !!tab.active && (info.status === "complete" || !!info.url);

/** Re-probes on panel open, tab switch and navigation (see reprobe); a newer probe wins over a slower older one. */
function useSuggestion(): Suggestion | "loading" {
  const [s, setS] = useState<Suggestion | "loading">("loading");
  useEffect(() => {
    let seq = 0;
    const check = async () => {
      const n = ++seq;
      setS("loading");
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
      const r = await suggest(tab?.url, liveProbes(tab?.id ?? -1));
      if (n === seq) setS(r);
    };
    const onActivated = () => void check();
    const onUpdated = (_id: number, info: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => void (reprobe(info, tab) && check());
    void check();
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => {
      seq++;
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    };
  }, []);
  return s;
}

const OFFER: Record<"maps" | "shopify" | "list" | "text", { tool: ToolId; icon: IconName }> = {
  maps: { tool: "maps", icon: "maps" },
  shopify: { tool: "shopify", icon: "shopify" },
  list: { tool: "list", icon: "list" },
  text: { tool: "text", icon: "text" },
};

function describe(s: Exclude<Suggestion, { kind: "unsupported" | "none" }>): [string, string] {
  if (s.kind === "maps") return [t("page.maps"), t("page.mapsHint")];
  if (s.kind === "shopify") return [t("page.shopify"), s.name];
  if (s.kind === "list") return [t("page.list", { count: s.count }), s.next ? t("page.listMore") : t("page.listOne")];
  return [t("page.text"), t("page.words", { count: s.words })];
}

export function ThisPage({ suggestion, onOpen, onQuickOpen }: { suggestion: Suggestion | "loading"; onOpen: (tool: ToolId) => void; onQuickOpen?: (tool: ToolId) => void }) {
  if (suggestion === "loading")
    return (
      <Card title={t("page.title")} className="this-page">
        <p className="muted row">
          <Icon name="spinner" /> {t("page.looking")}
        </p>
      </Card>
    );
  if (suggestion.kind === "none") return null;
  if (suggestion.kind === "unsupported")
    return (
      <Card title={t("page.title")} className="this-page">
        <EmptyState icon="offline" text={<><strong>{t("page.cant")}</strong> {t("page.cantWhy")}</>} />
      </Card>
    );
  const offer = OFFER[suggestion.kind];
  const [what, detail] = describe(suggestion);
  return (
    <Card title={t("page.title")} className="this-page">
      <div className="offer">
        <span className="offer-icon">
          <Icon name={offer.icon} size={22} />
        </span>
        <span className="offer-text">
          <strong>{what}</strong>
          <span className="muted">{detail}</span>
        </span>
        <Button variant="primary" onClick={() => (onQuickOpen && suggestion.kind === "list" ? onQuickOpen(offer.tool) : onOpen(offer.tool))}>
          {t(`page.go.${suggestion.kind}` as const)}
        </Button>
      </div>
    </Card>
  );
}

export function ToolGrid({ onOpen }: { onOpen: (tool: ToolId) => void }) {
  return (
    <nav className="tool-grid" aria-label={t("home.tools")}>
      {TOOLS.map((x) => (
        <button key={x.id} type="button" className="tool-tile" onClick={() => onOpen(x.id)}>
          <Icon name={x.icon} size={22} />
          <span>{t(`tool.${x.id}` as const)}</span>
        </button>
      ))}
    </nav>
  );
}

export function RecentRuns({runs,unavailable=false}:{runs:TableMeta[]|null;unavailable?:boolean}) {
  return (
    <Card
      title={t("home.recent")}
      actions={
        <Button variant="ghost" onClick={() => void openMasa({ page: "runs" })}>
          {t("home.allRuns")}
        </Button>
      }
    >
      {unavailable ? <p className="error" role="alert">{t("workspace.pendingView")}</p> : runs === null ? (
        <p className="muted">{t("common.loading")}</p>
      ) : runs.length === 0 ? (
        <p className="muted">{t("home.noRuns")}</p>
      ) : (
        <ul className="runs">
          {runs.map((r) => (
            <li key={r.id}>
              <button type="button" className="run-row" onClick={() => void openMasa({ page: "run", source: "panel", id: r.id! })}>
                <StatusDot tone={STATUS_TONE[r.status]} label={t(`status.${r.status}` as const)} />
                <span className="run-name">{r.name}</span>
                <span className="muted">{t("home.rows", { count: r.rowCount })}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** The panel's home: what this page offers, the seven tools, the last three runs. */
export function Home({ onOpen, onQuickOpen }: { onOpen: (tool: ToolId) => void; onQuickOpen?: (tool: ToolId) => void }) {
  const suggestion = useSuggestion();
  const {tables,unavailable}=usePanelIndex();
  const runs=tables?[...tables].sort((a,b)=>b.createdAt-a.createdAt).slice(0,3):null;
  return (
    <>
      <ThisPage suggestion={suggestion} onOpen={onOpen} onQuickOpen={onQuickOpen} />
      <ToolGrid onOpen={onOpen} />
      <RecentRuns runs={runs} unavailable={unavailable} />
    </>
  );
}
