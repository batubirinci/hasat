import { useEffect, useState } from "react";
import { BLOCKER_CATEGORIES, DEFAULT_UNBLOCKER, type BlockerAction, type UnblockerPolicy } from "@scraper61/shared";
import { MAX_SOLVES, okEndpoint, type SolverConfig } from "../../sw/solver";

const LABEL: Record<string, string> = {
  consent_banner: "Cookie / consent banner",
  age_verification: "Age gate",
  newsletter_popup: "Newsletter popup",
  other_popup: "Other popup",
  country_chooser: "Country chooser",
  cloudflare_turnstile: "Cloudflare Turnstile",
  recaptcha_v2: "reCAPTCHA v2",
  hcaptcha: "hCaptcha",
  recaptcha_v3: "reCAPTCHA v3",
  datadome: "DataDome",
  custom_captcha: "Other captcha",
};
const ACTIONS: BlockerAction[] = ["handle", "warn", "error"];

/** Settings in chrome.storage.local: the unblocker policy ("unblocker") and the opt-in captcha solver ("solver", key included). */
export function SettingsView() {
  const [policy, setPolicy] = useState<UnblockerPolicy>(DEFAULT_UNBLOCKER);
  const [solver, setSolver] = useState<SolverConfig>({ enabled: false, provider: "2captcha", key: "" });
  const [msg, setMsg] = useState("");
  useEffect(() => {
    void chrome.storage.local.get(["unblocker", "solver"]).then((s) => {
      setPolicy({ ...DEFAULT_UNBLOCKER, ...(s.unblocker as Partial<UnblockerPolicy> | undefined) });
      if (s.solver) setSolver(s.solver as SolverConfig);
    });
  }, []);
  async function save() {
    if (solver.enabled && !solver.key.trim()) return setMsg("Enter your solver API key, or turn the solver off.");
    if (solver.endpoint && !okEndpoint(solver.endpoint)) return setMsg("The API URL must be https (http only for localhost)");
    await chrome.storage.local.set({ unblocker: policy, solver: { ...solver, key: solver.key.trim() } });
    setMsg("Saved.");
  }
  return (
    <div className="card">
      <h3>Settings</h3>
      <div>Blockers before extraction · handle = remove / wait · warn = close if possible · error = the page fails</div>
      {BLOCKER_CATEGORIES.map((c) => (
        <label key={c} className="row">
          <span style={{ flex: 1 }}>{LABEL[c]}</span>
          <select style={{ width: "auto" }} value={policy[c]} onChange={(e) => setPolicy({ ...policy, [c]: e.target.value as BlockerAction })}>
            {ACTIONS.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </label>
      ))}
      <div>Captcha solver (optional, off by default)</div>
      <p className="muted">
        Solves reCAPTCHA v2, hCaptcha and Turnstile with your own 2Captcha or CapSolver account. Every solved captcha is billed by the provider (roughly $1–3 per 1,000); at most {MAX_SOLVES} are solved per run.
        The key stays in this browser and goes only to the provider — never to the daemon, recipes or logs.
      </p>
      <label className="row">
        <input type="checkbox" style={{ width: "auto" }} checked={solver.enabled} onChange={(e) => setSolver({ ...solver, enabled: e.target.checked })} /> Use the solver
      </label>
      <select value={solver.provider} onChange={(e) => setSolver({ ...solver, provider: e.target.value as SolverConfig["provider"], endpoint: undefined })}>
        <option value="2captcha">2Captcha</option>
        <option value="capsolver">CapSolver</option>
      </select>
      <input type="password" placeholder="API key" value={solver.key} onChange={(e) => setSolver({ ...solver, key: e.target.value })} />
      <input placeholder="Advanced: API URL of a compatible service (https; http only for localhost)" value={solver.endpoint ?? ""} onChange={(e) => setSolver({ ...solver, endpoint: e.target.value.trim() || undefined })} />
      <button className="primary" onClick={() => void save()}>
        Save
      </button>
      {msg && <div className="muted">{msg}</div>}
    </div>
  );
}
