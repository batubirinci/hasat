import { initTheme } from "./theme";

// Opened by the service worker (sw/cookies.ts) when the daemon asks for a site's cookies for a headless run.
void initTheme().catch(() => {}); // a pinned theme (Settings) applies here too
const hash = new URLSearchParams(location.hash.slice(1));
const id = hash.get("id") ?? "";
document.getElementById("host")!.textContent = hash.get("host") ?? ""; // text, never HTML
const answer = (allow: boolean) =>
  void chrome.runtime
    .sendMessage({ type: "cookieAnswer", id, allow })
    .catch(() => {})
    .finally(() => window.close());
// the click is the user gesture permissions.request needs; the optional "cookies" permission is asked only here
document.getElementById("allow")!.addEventListener("click", () => void chrome.permissions.request({ permissions: ["cookies"] }).then(answer, () => answer(false)));
document.getElementById("deny")!.addEventListener("click", () => answer(false));
