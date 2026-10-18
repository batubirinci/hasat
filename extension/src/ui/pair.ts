// Opened by the daemon for headless mode: pair.html#token=…&port=…&instance=headless.
// Not listed in web_accessible_resources, so ordinary web pages cannot open it.
const p = new URLSearchParams(location.hash.slice(1));
const token = p.get("token") ?? "";
const port = Number(p.get("port")) || undefined;
const instance = p.get("instance") === "headless" ? "headless" : "chrome";
const out = document.getElementById("out")!;

if (!/^[a-f0-9]{64}$/.test(token)) out.textContent = "Missing or invalid pairing token.";
else
  void chrome.storage.local.set({ daemonToken: token, daemonPort: port, instance }).then(() => {
    history.replaceState(null, "", location.pathname); // keep the token out of history
    out.textContent = "Paired with the local scraper61 daemon. You can close this tab.";
  });
