import { createRoot } from "react-dom/client";
import { initTheme } from "../theme";
import { TableList } from "./TableList";
import { TableView } from "./TableView";

void initTheme();
const id = Number(new URLSearchParams(location.search).get("id"));
createRoot(document.getElementById("root")!).render(id ? <TableView id={id} /> : <TableList />);
