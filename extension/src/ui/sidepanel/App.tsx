import { useRef, useState } from "react";
import type { Job } from "../../jobs";
import { startJob } from "../shared";
import { Header } from "./Header";
import { Home, type ToolId } from "./Home";
import { ListTool } from "./ListTool";
import { ContactsTool, ImagesTool, MapsTool, ShopifyTool, TextTool } from "./ModeTools";
import { PageTool } from "./PageTool";
import type { RunState, ToolProps } from "./RunStep";

type View = { home: true } | { tool: ToolId; autoSelect?: boolean };

const TOOL_VIEWS: Record<ToolId, (p: ToolProps) => JSX.Element> = { list: ListTool, pages: PageTool, contacts: ContactsTool, text: TextTool, images: ImagesTool, shopify: ShopifyTool, maps: MapsTool };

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
      <Header />
      <main className="panel-body">
        {"home" in view && <Home onOpen={(tool) => go({ tool })} onQuickOpen={(tool) => go({ tool, autoSelect: true })} />}
        {Tool && <Tool run={run} onRun={onRun} onStop={() => cancel.current()} onHome={home} autoSelect={"tool" in view ? view.autoSelect : undefined} />}
      </main>
    </div>
  );
}
