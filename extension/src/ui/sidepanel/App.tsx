import { useRef, useState } from "react";
import type { Job, JobProgress, JobResult } from "../../jobs";
import { openTable, startJob } from "../shared";
import { DaemonView } from "./DaemonView";
import { ListTool } from "./ListTool";
import { ContactsTool, ImagesTool, MapsTool, ShopifyTool, TextTool } from "./ModeTools";
import { PageTool } from "./PageTool";
import { RecipesView } from "./RecipesView";
import { Progress, Result } from "./RunViews";
import { SettingsView } from "./SettingsView";

type View = "menu" | "list" | "page" | "contacts" | "shopify" | "maps" | "images" | "text" | "running" | "result" | "recipes" | "daemon" | "settings";
const TOOLS: [View, string, string][] = [
  ["contacts", "EMAIL & SOCIAL", "Emails and social profiles of pages and their sub-pages."],
  ["shopify", "SHOPIFY", "A Shopify store's products as an import-ready CSV."],
  ["maps", "MAPS", "Places from a Google Maps search: rating, address, phone…"],
  ["images", "IMAGES", "Every image of the page, grouped by size; download them."],
  ["text", "TEXT", "The main text of pages, with word count and metadata."],
];

export function App() {
  const [view, setView] = useState<View>("menu");
  const [progress, setProgress] = useState<JobProgress>({ progress: true, count: 0 });
  const [result, setResult] = useState<JobResult | null>(null);
  const cancel = useRef<() => void>(() => {});
  const t0 = useRef(0);

  function run(job: Job) {
    setProgress({ progress: true, count: 0 });
    t0.current = Date.now();
    setView("running");
    cancel.current = startJob(job, (m) => {
      if ("finished" in m) {
        setResult(m);
        setView("result");
      } else setProgress(m);
    });
  }

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <b>scraper61</b>
          <small>open-source web scraper</small>
        </div>
        <nav className="tabs">
          <button onClick={() => view !== "running" && setView("menu")}>MENU</button>
          <button onClick={() => openTable()}>DATA</button>
          <button onClick={() => view !== "running" && setView("recipes")}>RECIPES</button>
          <button onClick={() => view !== "running" && setView("daemon")}>DAEMON</button>
          <button title="Settings" onClick={() => view !== "running" && setView("settings")}>
            ⚙
          </button>
        </nav>
      </header>
      {view === "menu" && (
        <>
          <button className="tool card" onClick={() => setView("list")}>
            <b>LIST EXTRACTOR</b>
            <span>Click one item — get the whole list, across pages.</span>
          </button>
          <button className="tool card" onClick={() => setView("page")}>
            <b>PAGE EXTRACTOR</b>
            <span>Extract the same fields from many similar pages.</span>
          </button>
          {TOOLS.map(([v, title, text]) => (
            <button key={v} className="tool card" onClick={() => setView(v)}>
              <b>{title}</b>
              <span>{text}</span>
            </button>
          ))}
        </>
      )}
      {view === "list" && <ListTool onRun={run} />}
      {view === "page" && <PageTool onRun={run} />}
      {view === "contacts" && <ContactsTool onRun={run} />}
      {view === "shopify" && <ShopifyTool onRun={run} />}
      {view === "maps" && <MapsTool onRun={run} />}
      {view === "images" && <ImagesTool onRun={run} />}
      {view === "text" && <TextTool onRun={run} />}
      {view === "settings" && <SettingsView />}
      {view === "recipes" && <RecipesView />}
      {view === "daemon" && <DaemonView />}
      {view === "running" && <Progress p={progress} t0={t0.current} onStop={() => cancel.current()} />}
      {view === "result" && result && <Result r={result} onDone={() => setView("menu")} />}
    </div>
  );
}
