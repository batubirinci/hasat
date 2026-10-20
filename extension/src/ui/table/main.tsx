import { createRoot } from "react-dom/client";
import { initLang } from "../i18n";
import { RunView } from "../masa/RunView";
import { initTheme } from "../theme";
import { TableList } from "./TableList";

await Promise.all([initLang(), initTheme()]).catch(() => {}); // a storage error must not leave the page blank
const id = Number(new URLSearchParams(location.search).get("id"));
createRoot(document.getElementById("root")!).render(
  id ? (
    <div className="app">
      <RunView route={{ page: "run", source: "panel", id }} />
    </div>
  ) : (
    <TableList />
  ),
);
