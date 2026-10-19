import { createRoot } from "react-dom/client";
import { initLang } from "../i18n";
import { initTheme } from "../theme";
import { App } from "./App";

// language and theme first, so the first render is already in the right ones
await Promise.all([initLang(), initTheme()]).catch(() => {}); // a storage error must not leave the panel blank
createRoot(document.getElementById("root")!).render(<App />);
