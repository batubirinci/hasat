import { initTheme } from "./theme";

// Opened by the daemon for headless mode: pair.html#token=…&port=…&instance=headless.
// Not listed in web_accessible_resources, so ordinary web pages cannot open it.
void initTheme().catch(() => {}); // a pinned theme (Settings) applies here too
const p = new URLSearchParams(location.hash.slice(1));
const token = p.get("token") ?? "";
const rawPort = p.get("port") ?? "";
const port = Number(rawPort);
const instance = p.get("instance") === "headless" ? "headless" : "chrome";
const out = document.getElementById("out")!;

if (!/^[a-f0-9]{64}$/.test(token)) out.textContent = "Missing or invalid pairing token.";
else if (rawPort && !(Number.isInteger(port) && port >= 1 && port <= 65535)) out.textContent = "Invalid port (1–65535).";
else
  void (rawPort ? Promise.resolve() : chrome.storage.local.remove("daemonPort"))
    .then(() => chrome.storage.local.set({ instance })) // first: the worker must know it is headless before a token arrives (no native pairing)
    .then(() => chrome.storage.local.set({ daemonToken: token, ...(rawPort ? { daemonPort: port } : {}) }))
    .then(() => {
      history.replaceState(null, "", location.pathname); // keep the token out of history
      out.textContent = "Paired with the local Hasat daemon. You can close this tab.";
    });
