import { useRef, useState } from "react";
import type { Job } from "../../jobs";
import { t } from "../i18n";
import { Button, Tabs } from "../kit";
import { startJob } from "../shared";
import { DaemonView } from "./DaemonView";
import { Header } from "./Header";
import { Home, type ToolId } from "./Home";
import { ListTool } from "./ListTool";
import { ContactsTool, ImagesTool, MapsTool, ShopifyTool, TextTool } from "./ModeTools";
import { PageTool } from "./PageTool";
import { RecipesView } from "./RecipesView";
import type { RunState, ToolProps } from "./RunStep";
import { SettingsView } from "./SettingsView";

type More = "recipes" | "connections" | "settings";
type View = { home: true } | { tool: ToolId } | { more: More };

const TOOL_VIEWS: Record<ToolId, (p: ToolProps) => JSX.Element> = { list: ListTool, pages: PageTool, contacts: ContactsTool, text: TextTool, images: ImagesTool, shopify: ShopifyTool, maps: MapsTool };

/** Recipes, connection and settings stay in the panel until milestone C moves them to the masa. */
function MoreView({ tab, setTab, onHome }: { tab: More; setTab: (m: More) => void; onHome: () => void }) {
  return (
    <div className="more">
      <div className="stepper-head">
        <Button variant="ghost" icon="back" label={t("common.back")} onClick={onHome} />
        <h2>{t("header.more")}</h2>
      </div>
      <Tabs<More>
        label={t("header.more")}
        value={tab}
        tabs={[
          { value: "recipes", label: t("more.recipes") },
          { value: "connections", label: t("more.connections") },
          { value: "settings", label: t("more.settings") },
        ]}
        onChange={setTab}
      />
      <div role="tabpanel">
        {tab === "recipes" && <RecipesView onConnections={() => setTab("connections")} />}
        {tab === "connections" && <DaemonView />}
        {tab === "settings" && <SettingsView />}
      </div>
    </div>
  );
}

export function App() {
  const [view, setView] = useState<View>({ home: true });
  const [run, setRun] = useState<RunState | null>(null);
  const cancel = useRef<() => void>(() => {});
  const running = !!run?.running;

  function onRun(job: Job) {
    const t0 = Date.now();
    setRun({ running: true, progress: { progress: true, count: 0 }, t0 });
    cancel.current = startJob(job, (m) => setRun("finished" in m ? { running: false, result: m } : { running: true, progress: m, t0 }));
  }
  /** Leaving a tool forgets its finished run; a running one keeps the panel in the tool. */
  const go = (v: View) => {
    if (running) return;
    setRun(null);
    setView(v);
  };
  const home = () => go({ home: true });

  const Tool = "tool" in view ? TOOL_VIEWS[view.tool] : null;
  return (
    <div className="panel">
      <Header locked={running} onConnections={() => go({ more: "connections" })} onMore={() => go({ more: "recipes" })} />
      <main className="panel-body">
        {"home" in view && <Home onOpen={(tool) => go({ tool })} />}
        {Tool && <Tool run={run} onRun={onRun} onStop={() => cancel.current()} onHome={home} />}
        {"more" in view && <MoreView tab={view.more} setTab={(more) => setView({ more })} onHome={home} />}
      </main>
    </div>
  );
}
