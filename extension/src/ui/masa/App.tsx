import {coherentPairedRead} from "../workspace-peer";
import { useEffect, useRef, useState } from "react";
import { onWorkspaceChange } from "../../workspace-events";
import { listTables } from "../../db";
import { useBridgeStatus } from "../daemon";
import { t } from "../i18n";
import { Icon, type IconName } from "../icons";
import { Chip, Logo, StatusDot, type Tone } from "../kit";
import { Connections } from "./Connections";
import { RecipePage } from "./RecipePage";
import { Recipes } from "./Recipes";
import { parseRoute, routeHash, sectionOf, type Route, type Section } from "./route";
import { PdfCompare } from "./PdfCompare";
import { CatalogMatch } from "./CatalogMatch";
import { RunList } from "./RunList";
import { filterRuns, fromDaemon, fromPanel, mergeRuns, type DaemonRuns, type RunItem } from "./runs";
import { RunView } from "./RunView";
import { Settings } from "./Settings";

const NAV: { section: Section; icon: IconName }[] = [
  { section: "runs", icon: "runs" },
  { section: "recipes", icon: "recipe" },
  { section: "workspace", icon: "upload" },
  { section: "connections", icon: "plug" },
  { section: "settings", icon: "settings" },
];
const DOT: Record<string, Tone> = { connected: "ok", connecting: "warn", unpaired: "neutral", unauthorized: "danger" };

/** The route of the page's hash, following hash changes (links, back/forward). */
export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(location.hash));
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

type Found = { runs: RunItem[]; recipes: { id: string; name: string }[] };

/** The header search: runs (both stores) and recipes by name; the results are links. Data is read when the field gets focus. */
function Search({bridge}:{bridge:ReturnType<typeof useBridgeStatus>}) {
  const bridgeRef=useRef(bridge);bridgeRef.current=bridge;
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Found | null>(null);
  const generation=useRef(0),active=useRef(false);
  const [unavailable,setUnavailable]=useState(false);
  async function load() {
    const n=++generation.current;setData(null);setUnavailable(false);
    try{
      const {value}=await coherentPairedRead(async(_,live,call)=>{
        const all=await listTables();
        // An explicitly unpaired profile can search its own panels. A paired but unreachable daemon is not an empty catalog.
        if(!live&&bridgeRef.current!=="unpaired")throw Error("workspace:pending");
        const panel=all.map(m=>fromPanel({...m,id:m.id!}));
        const [daemon,recipes]=live?await Promise.all([
          call<DaemonRuns>("list_runs",{limit:200}).then(r=>r.runs.map(fromDaemon)),
          call<{recipes:Found["recipes"]}>("list_recipes").then(r=>r.recipes),
        ]):[[],[]];
        return {runs:mergeRuns(panel,daemon),recipes};
      },()=>bridgeRef.current);
      if(n===generation.current)setData(value);
    }catch{if(n===generation.current){setData(null);setUnavailable(true);}}
  }
  useEffect(()=>{const stop=onWorkspaceChange(()=>{if(active.current)void load();});return ()=>{generation.current++;stop();};},[]);
  useEffect(()=>{if(active.current)void load();},[bridge]);
  const ql = q.trim().toLocaleLowerCase();
  const runs = ql && data ? filterRuns(data.runs, { source: "all", status: "all", q }).slice(0, 6) : [];
  const recipes = ql && data ? data.recipes.filter((r) => r.name.toLocaleLowerCase().includes(ql)).slice(0, 6) : [];
  function hide(){generation.current++;active.current=false;setOpen(false);}
  const close=()=>{setQ("");hide();};
  return (
    <div
      className="msearch"
      onKeyDown={(e) => e.key === "Escape" && close()}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && hide()}
    >
      <Icon name="search" />
      <input
        className="input"
        type="search"
        placeholder={t("masa.search")}
        aria-label={t("masa.search")}
        value={q}
        onFocus={() => {active.current=true;setOpen(true);void load();}}
        onChange={(e) => (setQ(e.target.value), setOpen(true))}
      />
      {open && ql && (
        <div className="msearch-results" role="region" aria-label={t("masa.searchResults")}>
          {unavailable ? <p className="error" role="alert">{t("workspace.pendingView")}</p> : !data ? (
            <p className="muted">{t("common.loading")}</p>
          ) : runs.length + recipes.length === 0 ? (
            <p className="muted">{t("masa.noResults")}</p>
          ) : (
            <>
              {runs.length > 0 && (
                <section>
                  <h3>{t("nav.runs")}</h3>
                  <ul>
                    {runs.map((r) => (
                      <li key={r.key}>
                        <a href={routeHash(r.route)} onClick={close}>
                          <span className="ellipsis">{r.name}</span>
                          <Chip>{t(`source.${r.source}`)}</Chip>
                        </a>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {recipes.length > 0 && (
                <section>
                  <h3>{t("nav.recipes")}</h3>
                  <ul>
                    {recipes.map((r) => (
                      <li key={r.id}>
                        <a href={routeHash({ page: "recipe", id: r.id })} onClick={close}>
                          <span className="ellipsis">{r.name}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Page({ route }: { route: Route }) {
  if (route.page === "pdf") return <PdfCompare />;
  if (route.page === "catalog-match") return <CatalogMatch />;
  if (route.page === "run") return <RunView route={route} />;
  if (route.page === "recipes" || route.page === "workspace") return <Recipes key={route.page} workspace={route.page === "workspace"}/>;
  if (route.page === "recipe") return <RecipePage key={route.id} id={route.id} />;
  if (route.page === "connections") return <Connections />;
  if (route.page === "settings") return <Settings />;
  return <RunList />;
}

/** Hasat masası: header (monogram, name, daemon dot, search), the left nav and the page of the hash route. */
export function App() {
  const route = useRoute();
  const section = sectionOf(route);
  const rawBridge=useBridgeStatus(),bridge=rawBridge??"unpaired";
  const main = useRef<HTMLElement>(null);
  const previous = useRef<string>();
  const at = routeHash(route);
  useEffect(() => {
    if(previous.current!==undefined&&previous.current!==at){
      // Enter: the transfer heading is the focus target. Return: restore the visible navigation entry.
      const target=at==="#/pdf"?document.getElementById("pdf-title"):previous.current==="#/pdf"&&at==="#/runs"?document.getElementById("open-pdf"):at==="#/workspace"?document.getElementById("ws-title"):
        previous.current==="#/workspace"&&at==="#/recipes"?document.getElementById("open-workspace"):null;
      (target??main.current)?.focus();
    }
    previous.current=at;
  }, [at]);
  return (
    <div className={route.page === "pdf" || route.page === "run" || route.page === "catalog-match" || route.page === "runs" ? "masa masa-run" : (section === "recipes" || section === "workspace") ? "masa masa-recipe" : "masa"}>
      <header className="mh">
        <a className="brand" href={routeHash({ page: "runs" })}>
          <Logo size={28} />
          <span className="wordmark">
            hasat <span className="wordmark-2">masası</span>
          </span>
        </a>
        <Search bridge={rawBridge}/>
        <a className="btn" id="open-pdf" href={routeHash({page:"pdf"})} title={t("pdf.title")} aria-label={t("pdf.title")} aria-current={route.page==="pdf"?"page":undefined}>{t("nav.pdf")}</a>
        <a className="mh-daemon" href={routeHash({ page: "connections" })} title={t(`daemon.${bridge}`)}>
          <StatusDot tone={DOT[bridge]} label={t(`daemon.${bridge}`)} />
          <span>{t("masa.daemon")}</span>
        </a>
      </header>
      <nav className="mnav" aria-label={t("masa.nav")}>
        {NAV.filter(n=>n.section!=="workspace" || rawBridge==="connected" || section==="workspace").map((n) => (
          <a key={n.section} id={n.section==="workspace"?"open-workspace":undefined} href={routeHash({ page: n.section })} aria-current={section === n.section ? "page" : undefined} title={n.section==="workspace"?t("workspace.title"):t(`nav.${n.section}`)}>
            <Icon name={n.icon} />
            <span>{n.section==="workspace"?t("workspace.nav"):t(`nav.${n.section}`)}</span>
          </a>
        ))}
      </nav>
      <main className="mmain" ref={main} tabIndex={-1}>
        <Page route={route} />
      </main>
    </div>
  );
}
