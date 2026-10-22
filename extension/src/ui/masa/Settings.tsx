import { useEffect, useState } from "react";
import { BLOCKER_CATEGORIES, DEFAULT_UNBLOCKER, type BlockerAction, type UnblockerPolicy } from "@hasat/shared";
import { MAX_SOLVES, okEndpoint, type SolverConfig } from "../../sw/solver";
import { t, type LangSetting } from "../i18n";
import { Button, Card, Field, Select, Toggle } from "../kit";
import type { ThemeSetting } from "../theme";

const ACTIONS: BlockerAction[] = ["handle", "warn", "error"];

/**
 * Settings in chrome.storage.local: the theme (applied at once), and on Save the language ("lang"; a change reloads the panel,
 * so it is saved with everything else rather than on its own), the unblocker policy ("unblocker"), whether the side panel's
 * runs follow robots.txt ("robots", default on; an agent's runs say it themselves) and the opt-in captcha solver ("solver", key included).
 */
export function Settings() {
  const [lang, setLang] = useState<LangSetting>("auto");
  const [theme, setTheme] = useState<ThemeSetting>("system");
  const [policy, setPolicy] = useState<UnblockerPolicy>(DEFAULT_UNBLOCKER);
  const [solver, setSolver] = useState<SolverConfig>({ enabled: false, provider: "2captcha", key: "" });
  const [robots, setRobots] = useState(true);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    void chrome.storage.local.get(["unblocker", "solver", "lang", "theme", "robots"]).then((s) => {
      setRobots(s.robots !== false);
      setPolicy({ ...DEFAULT_UNBLOCKER, ...(s.unblocker as Partial<UnblockerPolicy> | undefined) });
      if (s.solver) setSolver(s.solver as SolverConfig);
      if (s.lang === "tr" || s.lang === "en") setLang(s.lang);
      if (s.theme === "light" || s.theme === "dark") setTheme(s.theme);
    });
  }, []);
  async function save() {
    if (solver.enabled && !solver.key.trim()) return setMsg(t("settings.needKey"));
    if (solver.endpoint && !okEndpoint(solver.endpoint)) return setMsg(t("settings.badEndpoint"));
    await chrome.storage.local.set({ lang, unblocker: policy, robots, solver: { ...solver, key: solver.key.trim() } });
    setMsg(t("settings.saved"));
  }
  return (
    <div className="page settings">
      <header className="page-head">
        <h1>{t("nav.settings")}</h1>
      </header>
      <Card title={t("settings.look")}>
        <Field label={t("settings.lang")}>
          <Select<LangSetting>
            value={lang}
            options={[
              { value: "auto", label: t("settings.langAuto") },
              { value: "tr", label: "Türkçe" },
              { value: "en", label: "English" },
            ]}
            onChange={setLang}
          />
        </Field>
        <Field label={t("settings.theme")}>
          <Select<ThemeSetting>
            value={theme}
            options={[
              { value: "system", label: t("settings.themeSystem") },
              { value: "light", label: t("settings.themeLight") },
              { value: "dark", label: t("settings.themeDark") },
            ]}
            onChange={(v) => (setTheme(v), void chrome.storage.local.set({ theme: v }))}
          />
        </Field>
      </Card>
      <Card title={t("settings.blockers")}>
        <p className="muted">{t("settings.blockersHow")}</p>
        {BLOCKER_CATEGORIES.map((c) => (
          <div key={c} className="setting-row">
            <span>{t(`blocker.${c}` as const)}</span>
            <Select<BlockerAction> label={t(`blocker.${c}` as const)} value={policy[c]} options={ACTIONS.map((a) => ({ value: a, label: t(`action.${a}` as const) }))} onChange={(a) => setPolicy({ ...policy, [c]: a })} />
          </div>
        ))}
      </Card>
      <Card title={t("settings.robots")}>
        <p className="muted">{t("settings.robotsHow")}</p>
        <Toggle label={t("settings.followRobots")} checked={robots} onChange={setRobots} />
      </Card>
      <Card title={t("settings.solver")}>
        <p className="muted">{t("settings.solverHow", { max: MAX_SOLVES })}</p>
        <Toggle label={t("settings.useSolver")} checked={solver.enabled} onChange={(enabled) => setSolver({ ...solver, enabled })} />
        <Field label={t("settings.provider")}>
          <Select<SolverConfig["provider"]>
            value={solver.provider}
            options={[
              { value: "2captcha", label: "2Captcha" },
              { value: "capsolver", label: "CapSolver" },
            ]}
            onChange={(provider) => setSolver({ ...solver, provider, endpoint: undefined })}
          />
        </Field>
        <Field label={t("settings.key")}>
          <input className="input mono" type="password" autoComplete="off" value={solver.key} onChange={(e) => setSolver({ ...solver, key: e.target.value })} />
        </Field>
        <Field label={t("settings.endpoint")} hint={t("settings.endpointHint")}>
          <input className="input mono" value={solver.endpoint ?? ""} onChange={(e) => setSolver({ ...solver, endpoint: e.target.value.trim() || undefined })} />
        </Field>
      </Card>
      <div className="actions">
        <Button variant="primary" onClick={() => void save()}>
          {t("common.save")}
        </Button>
      </div>
      {msg && (
        <p className="muted" role="status">
          {msg}
        </p>
      )}
      <Card title={t("about.title")}>
        <p>
          <strong>Hasat</strong> {chrome.runtime.getManifest().version} · {t("about.license")}
        </p>
        <p className="muted">{t("about.what")}</p>
        <ul className="about-links">
          <li>
            {t("about.fonts")} — <a href="fonts/OFL.txt">SIL Open Font License</a>
          </li>
          <li>
            {t("about.icons")} — <a href="icons/LICENSE-tabler.txt">MIT</a>
          </li>
        </ul>
      </Card>
    </div>
  );
}
